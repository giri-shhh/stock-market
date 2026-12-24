package com.markews.data_ingestion.portfolio;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.util.List;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.CookieValue;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@Tag(name = "Device market")
class DevicePortfolioController {
    record DeviceHolding(String name, String value, String investedValue, String dayPnl, String unrealizedPnl) {}
    record DevicePortfolio(long validForMs, PortfolioReadModel.Summary summary, PortfolioReadModel.Allocation allocation,
                List<DeviceHolding> holdings, List<PortfolioService.HistoryPoint> history) {}

    private final PortfolioAccess access;
    private final PortfolioService portfolio;

    DevicePortfolioController(PortfolioAccess access, PortfolioService portfolio) {
        this.access = access;
        this.portfolio = portfolio;
    }

    @Operation(summary = "Read device portfolio", description = "Return the authenticated owner’s holdings, totals, allocation, monthly history and remaining session lifetime.")
    @ApiResponse(responseCode = "200", description = "Read-only device portfolio without broker connections.")
    @ApiResponse(responseCode = "401", description = "Missing or expired device session.")
    @GetMapping("/api/v1/device/portfolio")
    ResponseEntity<DevicePortfolio> portfolio(
            @Parameter(description = "HttpOnly owner session set by device unlock.")
            @CookieValue(name = "mp_device", required = false) String token) {
        var owner = access.authenticate(token);
        var dashboard = portfolio.dashboard(owner);
        var holdings = dashboard.holdings().stream()
                .map(h -> new DeviceHolding(h.name(), h.value(), h.investedValue(), h.dayPnl(), h.unrealizedPnl())).toList();
        var history = portfolio.history(owner, "1M");
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(new DevicePortfolio(
                access.remainingMillis(token), dashboard.summary(), dashboard.allocation(), holdings, history));
    }

    @Operation(summary = "Lock device", description = "Invalidate the current clock session, including its market stream.")
    @ApiResponse(responseCode = "204", description = "The device session is no longer authorized.")
    @PostMapping("/api/v1/device/lock")
    ResponseEntity<Void> lock(
            @Parameter(description = "HttpOnly owner session set by device unlock.")
            @CookieValue(name = "mp_device", required = false) String token) {
        access.lock(token);
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
    }
}
