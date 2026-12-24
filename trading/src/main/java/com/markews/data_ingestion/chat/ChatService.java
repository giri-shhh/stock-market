package com.markews.data_ingestion.chat;

import java.io.IOException;
import java.time.Duration;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeoutException;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.env.Environment;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
import reactor.core.publisher.Signal;

@Service
class ChatService {
    private static final String ALIAS = "market-pulse.ai.models.market-chat.";
    private static final int HISTORY_TURNS = 8;
    private static final int HISTORY_CHARACTERS = 24_000;
    private static final int REPLY_CHARACTERS = 32_000;
    private static final Duration HEARTBEAT_INTERVAL = Duration.ofSeconds(1);
    private static final Event HEARTBEAT = new Event(null, null);
    private static final Logger log = LoggerFactory.getLogger(ChatService.class);

    record Turn(ChatStore.Conversation conversation, ChatProvider provider, ChatProvider.Request request) {}
    record Start(String conversationId) {}
    record Delta(String text) {}
    record Failure(String code, String message) {}
    record Event(String name, Object data) {}

    @FunctionalInterface
    interface Events {
        void send(Event event) throws IOException;
    }

    private final Environment environment;
    private final ChatStore store;
    private final List<ChatProvider> providers;

    ChatService(Environment environment, ChatStore store, List<ChatProvider> providers) {
        this.environment = environment;
        this.store = store;
        this.providers = providers;
    }

    Turn open(String owner, String conversationId, String message) {
        String providerId = environment.getProperty(ALIAS + "provider", "openai").strip();
        String modelId = environment.getProperty(ALIAS + "model-id", "").strip();
        var provider = providers.stream().filter(candidate -> candidate.id().equals(providerId)).findFirst().orElse(null);
        if (modelId.isEmpty() || provider == null || !provider.configured()) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Market Pulse AI is not configured.");
        }
        Duration timeout = timeout();
        var conversation = conversationId == null ? store.create(owner) : store.find(conversationId, owner);
        if (conversation == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Conversation not found.");

        var user = new ChatProvider.Message(ChatProvider.Role.USER, message.strip());
        var recent = conversation.exchanges().reversed();
        int remaining = HISTORY_CHARACTERS - user.text().length();
        var messages = new ArrayList<ChatProvider.Message>();
        for (var exchange : recent.subList(0, Math.min(HISTORY_TURNS, recent.size()))) {
            remaining -= exchange.user().text().length() + exchange.assistant().text().length();
            if (remaining < 0) break;
            messages.add(exchange.assistant());
            messages.add(exchange.user());
        }
        messages.addFirst(user);
        return new Turn(conversation, provider, new ChatProvider.Request(modelId, List.copyOf(messages.reversed()), timeout));
    }

    private Duration timeout() {
        Duration value;
        try {
            value = Duration.parse(environment.getProperty(ALIAS + "timeout", "PT45S"));
        } catch (DateTimeParseException invalid) {
            value = Duration.ZERO;
        }
        if (value.isNegative() || value.isZero() || value.compareTo(Duration.ofMinutes(5)) > 0) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Market Pulse AI has an invalid timeout.");
        }
        return value;
    }

    void stream(Turn turn, Events events) throws IOException {
        events.send(new Event("start", new Start(turn.conversation().id())));
        var deadline = Mono.delay(turn.request().timeout()).map(ignored -> Signal.<Event>error(new TimeoutException()));
        var upstream = Flux.defer(() -> turn.provider().stream(turn.request())).filter(text -> !text.isEmpty())
                .map(text -> new Event("delta", new Delta(text))).materialize();
        var heartbeats = Flux.interval(HEARTBEAT_INTERVAL).map(ignored -> Signal.next(HEARTBEAT)).onBackpressureDrop();

        var reply = new StringBuilder();
        Failure streamFailure = null;
        // Closing the iterator on a failed write or interrupted worker cancels the provider subscription.
        try (var stream = Flux.merge(1, upstream, heartbeats, deadline).toStream(1)) {
            var signals = stream.iterator();
            while (signals.hasNext()) {
                var signal = signals.next();
                if (signal.isOnComplete()) break;
                if (signal.isOnError()) {
                    streamFailure = failure(signal.getThrowable());
                    break;
                }
                var event = signal.get();
                if (event.data() instanceof Delta delta) {
                    if (reply.length() + delta.text().length() > REPLY_CHARACTERS) {
                        streamFailure = failure(new ChatProvider.InterruptedReply());
                        break;
                    }
                    reply.append(delta.text());
                }
                events.send(event);
            }
        }

        if (Thread.currentThread().isInterrupted()) return;
        if (streamFailure != null) {
            events.send(new Event("error", streamFailure));
            return;
        }
        if (reply.toString().isBlank()) {
            events.send(new Event("error", failure(new ChatProvider.InterruptedReply())));
            return;
        }
        var assistant = new ChatProvider.Message(ChatProvider.Role.ASSISTANT, reply.toString());
        var exchange = new ChatStore.Exchange(turn.request().messages().getLast(), assistant);
        boolean saved;
        try {
            saved = store.append(turn.conversation(), exchange);
        } catch (DataAccessException unavailable) {
            events.send(new Event("error", new Failure("CHAT_STORAGE_UNAVAILABLE", "The reply could not be saved. Please try again.")));
            return;
        }
        if (saved) events.send(new Event("done", Map.of()));
        else events.send(new Event("error", new Failure("CHAT_CONFLICT", "Another turn updated this conversation. Please send your message again.")));
    }

    private static Failure failure(Throwable cause) {
        if (cause instanceof TimeoutException) return new Failure("CHAT_TIMEOUT", "The reply timed out. Please try again.");
        if (cause instanceof ChatProvider.InterruptedReply) {
            return new Failure("CHAT_INTERRUPTED", "The reply was interrupted. Please try again.");
        }
        log.warn("Market chat provider request failed ({})", cause.getClass().getSimpleName());
        return new Failure("CHAT_UNAVAILABLE", "Market Pulse AI could not finish the reply. Please try again.");
    }
}
