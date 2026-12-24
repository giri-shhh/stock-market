package com.markews.data_ingestion.chat;

import java.io.IOException;
import java.util.concurrent.FutureTask;

import com.markews.data_ingestion.portfolio.PortfolioAccess;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.task.AsyncTaskExecutor;
import org.springframework.dao.DataAccessException;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@Tag(name = "Market Pulse AI")
class ChatController {
    private static final Logger log = LoggerFactory.getLogger(ChatController.class);

    record Input(@NotBlank @Size(max = 4000) String message,
            @Pattern(regexp = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}") String conversationId) {}

    private final PortfolioAccess access;
    private final ChatService chat;
    private final AsyncTaskExecutor executor;

    ChatController(PortfolioAccess access, ChatService chat, @Qualifier("applicationTaskExecutor") AsyncTaskExecutor executor) {
        this.access = access;
        this.chat = chat;
        this.executor = executor;
    }

    @Operation(summary = "Stream a Market Pulse AI reply",
            description = "Starts or continues a conversation owned by the authenticated user. "
                    + "The stream sends start, delta, done, and error events containing JSON.")
    @SecurityRequirement(name = "PortfolioSession")
    @ApiResponse(responseCode = "200", description = "Named server-sent events for this chat turn.",
            content = @Content(mediaType = MediaType.TEXT_EVENT_STREAM_VALUE, schema = @Schema(type = "string")))
    @ApiResponse(responseCode = "400", description = "Invalid chat request.")
    @ApiResponse(responseCode = "401", description = "Missing or expired Market Pulse session.")
    @ApiResponse(responseCode = "404", description = "Conversation unavailable to the owner.")
    @ApiResponse(responseCode = "503", description = "Chat configuration or storage is unavailable.")
    @PostMapping(value = "/api/ai/chat", consumes = MediaType.APPLICATION_JSON_VALUE, produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    ResponseEntity<SseEmitter> stream(@Parameter(hidden = true)
            @RequestHeader(name = PortfolioAccess.SESSION_HEADER, required = false) String token,
            @Valid @RequestBody Input input) {
        var turn = chat.open(access.authenticateOwner(token), input.conversationId(), input.message());
        var emitter = new SseEmitter(turn.request().timeout().plusSeconds(15).toMillis());
        var task = new FutureTask<Void>(() -> {
            try {
                chat.stream(turn, event -> emitter.send(event.name() == null ? SseEmitter.event().comment("keep-alive")
                        : SseEmitter.event().name(event.name()).data(event.data(), MediaType.APPLICATION_JSON)));
                emitter.complete();
            } catch (IOException disconnected) {
                // The servlet container completes the request after a failed write.
            } catch (RuntimeException failure) {
                if (!Thread.currentThread().isInterrupted()) {
                    log.warn("Market chat stream ended unexpectedly ({})", failure.getClass().getSimpleName());
                    emitter.complete();
                }
            }
            return null;
        });
        emitter.onCompletion(() -> task.cancel(true));
        emitter.onError(error -> task.cancel(true));
        emitter.onTimeout(() -> {
            task.cancel(true);
            emitter.complete();
        });
        executor.execute(task);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Accel-Buffering", "no").body(emitter);
    }

    @ExceptionHandler(ResponseStatusException.class)
    ResponseEntity<ProblemDetail> status(ResponseStatusException error) {
        return problem(error.getBody());
    }

    @ExceptionHandler({MethodArgumentNotValidException.class, HttpMessageNotReadableException.class})
    ResponseEntity<ProblemDetail> validation() {
        return problem(ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST,
                "Enter a message of 1 to 4000 characters and supply a valid conversation ID when continuing a chat."));
    }

    @ExceptionHandler(DataAccessException.class)
    ResponseEntity<ProblemDetail> storage() {
        return problem(ProblemDetail.forStatusAndDetail(HttpStatus.SERVICE_UNAVAILABLE, "Market Pulse AI chat storage is unavailable."));
    }

    private static ResponseEntity<ProblemDetail> problem(ProblemDetail detail) {
        return ResponseEntity.status(detail.getStatus()).contentType(MediaType.APPLICATION_PROBLEM_JSON)
                .cacheControl(CacheControl.noStore()).body(detail);
    }
}
