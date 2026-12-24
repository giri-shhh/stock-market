package com.markews.data_ingestion.fred;

import com.markews.data_ingestion.dto.HttpError;
import com.markews.data_ingestion.fred.FredSeries.Observation;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@Tag(name = "U.S. Treasury Yields", description = "Daily Treasury yields and yield curve spread stored from FRED.")
@RestController
@RequestMapping("/api/v1/market/treasury-yields")
class FredTreasuryController {
    private final FredStore store;
    private final CronExpression schedule;

    FredTreasuryController(FredStore store, FredProperties properties) {
        this.store = store;
        schedule = properties.enabled() && !Scheduled.CRON_DISABLED.equals(properties.cron())
            ? CronExpression.parse(properties.cron()) : null;
    }

    @Operation(summary = "Get the stored U.S. Treasury snapshot",
        description = "Returns the two latest valid observations and recent history for each FRED series. "
            + "Yields are in percent, the spread is in percentage points, and changes are in basis points.")
    @ApiResponse(responseCode = "200", description = "Treasury observations and sync status per series.")
    @ApiResponse(responseCode = "503", description = "The Treasury observation store could not be read.",
        content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping
    List<Quote> yields() {
        var now = Instant.now();
        try {
            return Arrays.stream(FredSeries.values()).map(series -> quote(series, now)).toList();
        } catch (DataAccessException failure) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Treasury storage unavailable");
        }
    }

    Quote quote(FredSeries series, Instant now) {
        var snapshot = store.read(series);
        var observations = snapshot.observations();
        var lastSync = snapshot.lastSuccessfulSyncAt();
        if (observations.isEmpty()) {
            return new Quote(series, FredSeries.SOURCE, series.unit, null, null, null, List.of(), lastSync, Status.UNAVAILABLE);
        }
        var latest = observations.getLast();
        var previous = observations.size() > 1 ? observations.get(observations.size() - 2) : null;
        var change = previous == null ? null : latest.value().subtract(previous.value()).movePointRight(2);
        var historyStart = latest.date().minusDays(29);
        var history = observations.stream().filter(point -> !point.date().isBefore(historyStart)).toList();
        var status = snapshot.lastAttemptFailed() || overdue(lastSync, now) ? Status.DELAYED : Status.READY;
        return new Quote(series, FredSeries.SOURCE, series.unit, latest, previous, change, history, lastSync, status);
    }

    private boolean overdue(Instant lastSync, Instant now) {
        if (lastSync == null || schedule == null) return true;
        // Check the job cadence. Weekends, holidays and empty FRED responses leave dates unchanged.
        var next = schedule.next(lastSync.atZone(FredProperties.NEW_YORK));
        return next != null && now.isAfter(next.plusHours(1).toInstant());
    }

    enum Status { READY, DELAYED, UNAVAILABLE }

    record Quote(FredSeries seriesId, String source, FredSeries.Unit unit, Observation latest, Observation previous,
                 BigDecimal changeBps, List<Observation> history, Instant lastSuccessfulSyncAt, Status status) {}
}
