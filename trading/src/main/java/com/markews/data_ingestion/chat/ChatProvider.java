package com.markews.data_ingestion.chat;

import java.time.Duration;
import java.util.List;

import reactor.core.publisher.Flux;

interface ChatProvider {
    enum Role { USER, ASSISTANT }

    record Message(Role role, String text) {}
    record Request(String modelId, List<Message> messages, Duration timeout) {}

    class InterruptedReply extends RuntimeException {}

    String id();

    boolean configured();

    // Complete only when the provider confirms a successful finish. Cancellation closes the upstream request.
    Flux<String> stream(Request request);
}
