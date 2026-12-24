package com.markews.data_ingestion.eia;

import static com.markews.data_ingestion.eia.EiaBrentClient.SERIES;
import static com.markews.data_ingestion.eia.EiaBrentSync.HISTORY_YEARS;

import com.markews.data_ingestion.dto.HttpError;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@Tag(name = "EIA Brent Spot Reference", description = "Stored daily Brent spot observations from EIA series RBRTE in USD per barrel.")
@RestController
@RequestMapping("/api/v1/market/crude/brent")
class EiaBrentController {
    private final EiaBrentStore store;
    private final EiaBrentClient client;
    private final Duration syncTimeout;

    EiaBrentController(EiaBrentStore store, EiaBrentClient client,
                       @Value("${eia.brent.refresh-ms}") long refreshMs) {
        this.store = store;
        this.client = client;
        syncTimeout = Duration.ofMillis(refreshMs).multipliedBy(2);
    }

    @Operation(summary = "Get the latest EIA Brent reference price",
        description = "Returns the most recent and previous stored daily spot observations, the last successful sync time "
                + "and the data status. DELAYED indicates saved data with synchronization disabled, failed or overdue. "
                + "UNAVAILABLE indicates an empty store.")
    @ApiResponse(responseCode = "200", description = "EIA reference quote and sync status.")
    @ApiResponse(responseCode = "503", description = "The EIA Brent observation store could not be read.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping
    Quote quote() {
        var snapshot = read();
        var prices = snapshot.observations();
        var lastSync = snapshot.lastSuccessfulSyncAt();
        var status = prices.isEmpty() ? Status.UNAVAILABLE
            : !client.enabled() || snapshot.lastAttemptFailed() || lastSync == null
                || lastSync.plus(syncTimeout).isBefore(Instant.now()) ? Status.DELAYED : Status.READY;
        return new Quote("EIA", SERIES, "USD/bbl", prices.isEmpty() ? null : prices.getLast(),
            prices.size() < 2 ? null : prices.get(prices.size() - 2), lastSync, status);
    }

    @Operation(summary = "Get EIA Brent daily history",
        description = "Returns stored observations in ascending date order. The range ends on the latest date in storage. "
                + "An empty observation store returns an empty list.")
    @ApiResponse(responseCode = "200", description = "Stored daily observations in USD per barrel.")
    @ApiResponse(responseCode = "400", description = "Unsupported history range.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The EIA Brent observation store could not be read.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/history")
    List<EiaBrentClient.Observation> history(
            @Parameter(description = "Lookback from the latest stored date. 1D returns the latest observation and ALL spans up to five years.", example = "1M",
                       schema = @Schema(defaultValue = "1M", allowableValues = {"1D", "1W", "1M", "3M", "1Y", "ALL"}))
            @RequestParam(name = "range", defaultValue = "1M") String range) {
        if (!List.of("1D", "1W", "1M", "3M", "1Y", "ALL").contains(range)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid Brent history range");
        }
        var prices = read().observations();
        if (prices.isEmpty()) return prices;
        var latest = prices.getLast();
        var start = rangeStart(range, latest.date());
        return prices.stream().filter(price -> !price.date().isBefore(start)).toList();
    }

    private EiaBrentStore.Snapshot read() {
        try {
            return store.read();
        } catch (DataAccessException exception) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Brent storage unavailable");
        }
    }

    private static LocalDate rangeStart(String range, LocalDate latest) {
        return switch (range) {
            case "1D" -> latest;
            case "1W" -> latest.minusDays(6);
            case "1M" -> latest.minusMonths(1);
            case "3M" -> latest.minusMonths(3);
            case "1Y" -> latest.minusYears(1);
            case "ALL" -> latest.minusYears(HISTORY_YEARS);
            default -> throw new IllegalArgumentException("Invalid Brent history range");
        };
    }

    enum Status { READY, DELAYED, UNAVAILABLE }

    @Schema(name = "EiaBrentQuote", description = "Daily Brent reference prices from EIA series RBRTE.")
    record Quote(String source, String series, String unit, EiaBrentClient.Observation latest,
                 EiaBrentClient.Observation previous, Instant lastSuccessfulSyncAt, Status status) {}
}
