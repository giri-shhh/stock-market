package com.markews.data_ingestion.chat;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import com.markews.data_ingestion.portfolio.PortfolioAccess;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.context.annotation.FilterType;
import org.springframework.context.annotation.Import;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import reactor.core.publisher.Flux;
import tools.jackson.databind.json.JsonMapper;

@WebMvcTest(controllers = ChatController.class, includeFilters = @ComponentScan.Filter(
        type = FilterType.REGEX, pattern = "com.markews.data_ingestion.portfolio.PortfolioSessionController"))
@Import({ChatService.class, PortfolioAccess.class})
@TestPropertySource(properties = {
    "portfolio.owners-json={\"alice\":{\"pinEnv\":\"ALICE_PIN\"},\"bob\":{\"pinEnv\":\"BOB_PIN\"}}",
    "ALICE_PIN=7024", "BOB_PIN=8305"
})
class ChatControllerTest {
    private static final String ID = "d45ceee6-6fa0-4615-84bb-ccc08d32608d";
    private static final String ALIAS = "market-pulse.ai.models.market-chat.";

    @Autowired MockMvc mvc;
    @Autowired JsonMapper json;
    @Autowired ConfigurableEnvironment environment;
    @MockitoBean OpenAiChatProvider provider;
    @MockitoBean ChatStore store;
    private final Map<String, Object> settings = new ConcurrentHashMap<>();

    @BeforeEach
    void configure() {
        settings.put(ALIAS + "model-id", "model-first");
        settings.put(ALIAS + "timeout", "PT45S");
        environment.getPropertySources().addFirst(new MapPropertySource("test-chat-alias", settings));
        when(provider.id()).thenReturn("openai");
        when(provider.configured()).thenReturn(true);
    }

    @Test
    void requiresAuthenticationAndValidInput() throws Exception {
        mvc.perform(chat(null, Map.of("message", "hello"))).andExpect(status().isUnauthorized());
        String token = login("7024").token();
        mvc.perform(chat(token, Map.of("message", "  "))).andExpect(status().isBadRequest());
        mvc.perform(chat(token, Map.of("message", "a".repeat(4001)))).andExpect(status().isBadRequest());
        mvc.perform(chat(token, Map.of("message", "hello", "conversationId", "bad"))).andExpect(status().isBadRequest());
        verifyNoInteractions(store);
    }

    @Test
    void authenticatedOwnersCannotContinueEachOthersConversations() throws Exception {
        var alice = login("7024");
        var bob = login("8305");
        when(store.find(ID, alice.ownerKey())).thenReturn(new ChatStore.Conversation(ID, alice.ownerKey(), 0, List.of()));
        when(provider.stream(any())).thenReturn(Flux.just("Alice's reply"));
        when(store.append(any(), any())).thenReturn(true);

        assertThat(read(chat(alice.token(), Map.of("message", "my chat", "conversationId", ID))))
                .contains("event:done");
        mvc.perform(chat(bob.token(), Map.of("message", "continue", "conversationId", ID)))
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.detail").value("Conversation not found."));
        verify(store).find(ID, bob.ownerKey());
    }

    @Test
    void resolvesTheAliasAgainAndSendsRecentHistoryWithTheNewModel() throws Exception {
        var alice = login("7024");
        var empty = new ChatStore.Conversation(ID, alice.ownerKey(), 0, List.of());
        when(store.create(alice.ownerKey())).thenReturn(empty);
        var requests = new ArrayList<ChatProvider.Request>();
        when(provider.stream(any())).thenAnswer(call -> {
            var incoming = call.<ChatProvider.Request>getArgument(0);
            requests.add(incoming);
            return Flux.just("From ", incoming.modelId());
        });
        var current = new AtomicReference<>(empty);
        when(store.find(ID, alice.ownerKey())).thenAnswer(call -> current.get());
        when(store.append(any(), any())).thenAnswer(call -> {
            var previous = current.get();
            var exchanges = new ArrayList<>(previous.exchanges());
            exchanges.add(call.getArgument(1));
            current.set(new ChatStore.Conversation(ID, alice.ownerKey(), previous.revision() + 1, exchanges));
            return true;
        });

        assertThat(read(chat(alice.token(), Map.of("message", "first prompt"))))
                .containsSubsequence("event:start", ID, "event:delta", "From ", "model-first", "event:done");
        settings.put(ALIAS + "model-id", "model-second");
        var reauthenticated = login("7024");
        assertThat(reauthenticated.ownerKey()).isEqualTo(alice.ownerKey());
        assertThat(read(chat(reauthenticated.token(), Map.of("message", "follow-up", "conversationId", ID))))
                .containsSubsequence("event:start", ID, "event:delta", "model-second", "event:done");
        assertThat(requests).extracting(ChatProvider.Request::modelId).containsExactly("model-first", "model-second");
        assertThat(requests.getLast().messages()).containsExactly(
                new ChatProvider.Message(ChatProvider.Role.USER, "first prompt"),
                new ChatProvider.Message(ChatProvider.Role.ASSISTANT, "From model-first"),
                new ChatProvider.Message(ChatProvider.Role.USER, "follow-up"));
    }

    @Test
    void returnsACleanConfigurationErrorAndCancelsATimedOutReplyWithoutSavingIt() throws Exception {
        var alice = login("7024");
        settings.put(ALIAS + "model-id", "");
        mvc.perform(chat(alice.token(), Map.of("message", "hello"))).andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.detail").value("Market Pulse AI is not configured."));
        verifyNoInteractions(store);

        settings.put(ALIAS + "model-id", "model-first");
        settings.put(ALIAS + "timeout", "PT0.25S");
        var cancelled = new AtomicBoolean();
        when(store.create(alice.ownerKey())).thenReturn(new ChatStore.Conversation(ID, alice.ownerKey(), 0, List.of()));
        when(provider.stream(any())).thenReturn(Flux.just("Partial").concatWith(Flux.never()).doOnCancel(() -> cancelled.set(true)));
        assertThat(read(chat(alice.token(), Map.of("message", "hello"))))
                .containsSubsequence("event:start", "event:delta", "Partial", "event:error", "CHAT_TIMEOUT")
                .doesNotContain("event:done");
        assertThat(cancelled).isTrue();
        verify(store, never()).append(any(), any());
    }

    private record Session(String token, String ownerKey) {}

    private Session login(String pin) throws Exception {
        var response = mvc.perform(post("/api/v1/portfolio/unlock").header("X-Portfolio-Pin", pin))
                .andExpect(status().isOk()).andReturn().getResponse();
        return json.readValue(response.getContentAsString(), Session.class);
    }

    private MockHttpServletRequestBuilder chat(String token, Map<String, String> body) {
        var request = post("/api/ai/chat").contentType(MediaType.APPLICATION_JSON)
                .accept(MediaType.TEXT_EVENT_STREAM, MediaType.APPLICATION_PROBLEM_JSON).content(json.writeValueAsString(body));
        return token == null ? request : request.header(PortfolioAccess.SESSION_HEADER, token);
    }

    private String read(MockHttpServletRequestBuilder chat) throws Exception {
        var pending = mvc.perform(chat).andExpect(request().asyncStarted()).andReturn();
        return mvc.perform(asyncDispatch(pending)).andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith(MediaType.TEXT_EVENT_STREAM))
                .andReturn().getResponse().getContentAsString();
    }
}
