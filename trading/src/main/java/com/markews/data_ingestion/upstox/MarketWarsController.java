package com.markews.data_ingestion.upstox;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.headers.Header;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@Tag(name = "Market Wars", description = "NIFTY 50 battle snapshots and ordered updates.")
class MarketWarsController {
    private final MarketWarsLive wars;

    MarketWarsController(MarketWarsLive wars) { this.wars = wars; }

    @Operation(summary = "Stream the NIFTY 50 battle",
            description = "Sends a snapshot of the session, score, and recent hits followed by ordered battle events. "
                    + "Reconnect to receive a current snapshot. Replay uses an independent deterministic fixture.")
    @ApiResponse(responseCode = "200", description = "SSE connection with snapshot and battle events containing JSON.",
            content = @Content(mediaType = MediaType.TEXT_EVENT_STREAM_VALUE, schema = @Schema(type = "string")),
            headers = @Header(name = "X-Accel-Buffering", description = "Disables proxy buffering for the stream.",
                    schema = @Schema(type = "string", example = "no")))
    @GetMapping(value = "/api/v1/market/market-wars/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    ResponseEntity<SseEmitter> stream(@Parameter(description = "Optional replay start in Unix epoch milliseconds. "
            + "Reuse this value on reconnect to restore the same replay position.") @RequestParam(required = false) Long replayStart) {
        long now = System.currentTimeMillis();
        if (replayStart != null && (replayStart < now - 86_400_000 || replayStart > now + 10_000)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid replay start");
        }
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Accel-Buffering", "no")
                .body(wars.subscribe(replayStart));
    }
}
