package com.markews.data_ingestion.controller;

import com.markews.data_ingestion.domain.SpotMarketSnapshot;
import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.service.SpotMarketService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.ExampleObject;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Tag(name = "CoinDCX Ethereum", description = "Compatibility routes for the configured Ethereum spot market.")
@RestController
@RequestMapping("/api/v1/market/eth")
public class EthereumMarketController {
    private final SpotMarketService service;
    private final BitcoinMarketStreamService stream;

    public EthereumMarketController(SpotMarketService service, BitcoinMarketStreamService stream) {
        this.service = service;
        this.stream = stream;
    }

    @Operation(summary = "Get the Ethereum quote",
        description = "Returns the configured Ethereum snapshot from the shared spot cache. It includes connection state, "
                + "freshness threshold in milliseconds and revision. The quote can be null before data arrives.")
    @ApiResponse(responseCode = "200", description = "Latest Ethereum snapshot.")
    @GetMapping("/quote")
    public SpotMarketSnapshot quote() {
        return service.ethereumSnapshot();
    }

    @Operation(summary = "Stream Ethereum quotes",
        description = "Opens a server-sent event connection and sends the current Ethereum snapshot followed by updates. "
                + "Each quote event contains the same JSON shape as the quote route.")
    @ApiResponse(responseCode = "200", description = "SSE connection. Each event has a named event field and a JSON data payload.",
            content = @Content(mediaType = "text/event-stream", schema = @Schema(type = "string"),
                    examples = @ExampleObject(value = "event: quote\ndata: {\"symbol\":\"ETHINR\",\"pair\":\"I-ETH_INR\",\"quoteCurrency\":\"INR\",\"quote\":null,\"connected\":false,\"freshnessMs\":90000,\"revision\":0}\n\n")))
    @GetMapping(value = "/stream", produces = "text/event-stream")
    public SseEmitter stream() {
        return stream.subscribeEthereum(service::ethereumSnapshot);
    }
}
