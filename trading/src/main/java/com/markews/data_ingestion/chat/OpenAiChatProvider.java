package com.markews.data_ingestion.chat;

import java.util.ArrayList;
import java.util.concurrent.atomic.AtomicBoolean;

import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.messages.SystemMessage;
import org.springframework.ai.chat.messages.UserMessage;
import org.springframework.ai.chat.prompt.Prompt;
import org.springframework.ai.openai.OpenAiChatModel;
import org.springframework.ai.openai.OpenAiChatOptions;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import reactor.core.publisher.Flux;

@Component
class OpenAiChatProvider implements ChatProvider {
    private final OpenAiChatModel model;

    OpenAiChatProvider(@Value("${market-pulse.ai.openai.api-key:}") String apiKey,
            @Value("${market-pulse.ai.openai.base-url:https://api.openai.com/v1}") String baseUrl) {
        model = apiKey.isBlank() ? null : OpenAiChatModel.builder().options(OpenAiChatOptions.builder()
                .apiKey(apiKey.strip()).baseUrl(baseUrl).maxRetries(0).build()).build();
    }

    @Override
    public String id() { return "openai"; }

    @Override
    public boolean configured() { return model != null; }

    @Override
    public Flux<String> stream(Request request) {
        return Flux.defer(() -> {
            var messages = new ArrayList<org.springframework.ai.chat.messages.Message>();
            messages.add(new SystemMessage("You are Market Pulse AI. Answer clearly and concisely. "
                    + "You have no access to live quotes, dashboard data, or portfolios. "
                    + "Use only market data supplied by the user when discussing current prices or moves."));
            request.messages().forEach(message -> messages.add(switch (message.role()) {
                case USER -> new UserMessage(message.text());
                case ASSISTANT -> new AssistantMessage(message.text());
            }));
            var options = OpenAiChatOptions.builder().model(request.modelId()).timeout(request.timeout())
                    .maxCompletionTokens(2048).build();
            var finished = new AtomicBoolean();
            return model.stream(new Prompt(messages, options)).<String>handle((response, sink) -> {
                var generation = response.getResult();
                if (generation == null) return;
                var reason = generation.getMetadata().getFinishReason();
                if ("STOP".equals(reason)) finished.set(true);
                else if (reason != null && !reason.isBlank()) {
                    sink.error(new InterruptedReply());
                    return;
                }
                String text = generation.getOutput().getText();
                if (text != null && !text.isEmpty()) sink.next(text);
            }).concatWith(Flux.defer(() -> finished.get() ? Flux.empty() : Flux.error(new InterruptedReply())));
        });
    }
}
