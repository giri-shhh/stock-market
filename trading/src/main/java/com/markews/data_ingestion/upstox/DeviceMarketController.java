package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.portfolio.PortfolioAccess;
import com.markews.data_ingestion.upstox.DeviceMarketProperties.Symbol;
import io.micrometer.core.instrument.MeterRegistry;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.enums.ParameterIn;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@Tag(name = "Device market")
@SecurityRequirement(name = "PortfolioSession")
@RequestMapping("/api/v1/device/market")
class DeviceMarketController {
    private final PortfolioAccess access;
    private final DeviceMarketService service;
    private final DeviceMarketHistory history;
    private final DeviceMarketStream stream;
    private final MeterRegistry metrics;

    DeviceMarketController(PortfolioAccess access, DeviceMarketService service, DeviceMarketHistory history,
                           DeviceMarketStream stream, MeterRegistry metrics) {
        this.access = access;
        this.service = service;
        this.history = history;
        this.stream = stream;
        this.metrics = metrics;
    }

    private String authorize(HttpServletRequest request) {
        var token = request.getHeader(PortfolioAccess.SESSION_HEADER);
        if (token == null && request.getCookies() != null) {
            for (Cookie cookie : request.getCookies()) {
                if ("mp_device".equals(cookie.getName())) token = cookie.getValue();
            }
        }
        access.authenticateOwner(token);
        return token;
    }

    private List<Symbol> selection(HttpServletRequest request) {
        var values = request.getParameterValues("symbols");
        if (values != null && values.length != 1) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        return Symbol.select(request.getParameter("symbols"));
    }

    @Operation(summary = "Read clock quotes", description = "Authenticated latest batch with provider health, sequence and exchange timestamps.")
    @Parameter(name = "symbols", in = ParameterIn.QUERY, description = "Comma-separated subset of NIFTY50,SENSEX,GOLD,SILVER.")
    @ApiResponse(responseCode = "200", description = "Ordered quotes including unavailable instruments.")
    @GetMapping("/snapshot")
    ResponseEntity<DeviceMarketService.Frame> snapshot(HttpServletRequest request) {
        authorize(request);
        var symbols = selection(request);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(metrics.timer("device.market.snapshot.duration")
                .record(() -> service.snapshot().only(symbols)));
    }

    @Operation(summary = "Read clock sparklines", description = "One-minute closes matching the quote session and contract. Empty until matching history is available.")
    @Parameter(name = "symbols", in = ParameterIn.QUERY, description = "Comma-separated subset of NIFTY50,SENSEX,GOLD,SILVER.")
    @ApiResponse(responseCode = "200", description = "Bounded session price series.")
    @GetMapping("/history")
    ResponseEntity<DeviceMarketHistory.History> history(HttpServletRequest request,
            @Parameter(description = "Maximum points per series, from 4 through 150.")
            @RequestParam(defaultValue = "120") int points) {
        authorize(request);
        var symbols = selection(request);
        if (points < 4 || points > 150) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(metrics.timer("device.market.history.duration")
                .record(() -> history.history(service.snapshot().only(symbols), points)));
    }

    @Operation(summary = "Stream clock prices", description = "Named SSE frames with a process epoch and increasing snapshot sequence.")
    @Parameter(name = "symbols", in = ParameterIn.QUERY, description = "Comma-separated subset of NIFTY50,SENSEX,GOLD,SILVER.")
    @ApiResponse(responseCode = "200", description = "Initial snapshot, coalesced quotes, status events and heartbeats.")
    @GetMapping(value = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    ResponseEntity<SseEmitter> stream(HttpServletRequest request) {
        var token = authorize(request);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Accel-Buffering", "no")
                .body(stream.subscribe(selection(request), token));
    }
}
