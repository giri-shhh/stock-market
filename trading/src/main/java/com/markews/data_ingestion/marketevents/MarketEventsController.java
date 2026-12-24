package com.markews.data_ingestion.marketevents;

import static com.markews.data_ingestion.marketevents.MarketEvent.IST;

import com.markews.data_ingestion.dto.HttpError;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.time.Instant;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Locale;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@Tag(name = "Market Events", description = "Upcoming economic releases and central-bank events from the stored India and US calendars.")
@RestController
@RequestMapping("/api/market-events")
public class MarketEventsController {
    private final MarketEventRepository repository;

    public MarketEventsController(MarketEventRepository repository) {
        this.repository = repository;
    }

    @Operation(summary = "List upcoming market events",
        description = "Returns upcoming events sorted by IST display date and start time, plus source freshness. Today is "
                + "included in the day window. Events with no published start time can appear as date-only entries.")
    @ApiResponse(responseCode = "200", description = "Upcoming events and source freshness metadata.")
    @ApiResponse(responseCode = "400", description = "Invalid country or category, or a non-positive number of days or results.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping
    public Response upcoming(
            @Parameter(description = "Number of IST calendar days to include, starting today. Values above 30 are capped at 30.", example = "7",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "7", minimum = "1"))
            @RequestParam(defaultValue = "7") int days,
            @Parameter(description = "Maximum event count. Values above 100 are capped at 100.", example = "5",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "5", minimum = "1"))
            @RequestParam(defaultValue = "5") int limit,
            @Parameter(description = "Filter by country. Omit to include both India and the United States.", example = "IN")
            @RequestParam(required = false) MarketEvent.Country country,
            @Parameter(description = "Filter by the event category.", example = "CPI")
            @RequestParam(required = false) MarketEvent.Category category) {
        if (days < 1 || limit < 1) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "days and limit must be positive");
        }
        Instant now = Instant.now();
        return new Response(repository.upcoming(now, now.atZone(IST).toLocalDate(), Math.min(days, 30),
            Math.min(limit, 100), country, category), repository.freshness());
    }

    public record Response(List<MarketEvent> events, List<MarketEventRepository.SourceFreshness> sources) {}

    private static final int RANGE_LIMIT = 2500;

    @Operation(summary = "List market events overlapping an IST calendar range",
        description = "The from date is inclusive and to is exclusive. Both are ISO dates, at most 62 days apart.")
    @ApiResponse(responseCode = "200", description = "Overlapping events, source freshness and the truncation flag.")
    @ApiResponse(responseCode = "400", description = "Invalid range or filter.",
        content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/range")
    public RangeResponse range(
            @Parameter(description = "Inclusive IST calendar date.", example = "2026-10-26")
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
            @Parameter(description = "Exclusive IST calendar date.", example = "2026-12-07")
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to,
            @Parameter(description = "Comma-separated event groups. Omit to include every group.")
            @RequestParam(required = false) List<MarketEvent.Group> groups,
            @Parameter(description = "Event impact classification, such as HIGH.")
            @RequestParam(required = false) MarketEvent.Impact impact,
            @Parameter(description = "Limit results to the given country or GLOBAL market events.")
            @RequestParam(required = false) MarketEvent.Country country,
            @Parameter(description = "Exchange code, such as NSE or NYSE.")
            @RequestParam(required = false) String exchange,
            @Parameter(description = "Exact ticker symbol, matched without case sensitivity.")
            @RequestParam(required = false) String ticker) {
        long days = ChronoUnit.DAYS.between(from, to);
        if (days < 1 || days > 62) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "The range must span 1 to 62 days");
        }
        var events = repository.range(from, to, groups, impact, country, filterCode(exchange), filterCode(ticker), RANGE_LIMIT + 1);
        boolean truncated = events.size() > RANGE_LIMIT;
        return new RangeResponse(truncated ? events.subList(0, RANGE_LIMIT) : events, repository.freshness(), truncated);
    }

    private static String filterCode(String value) {
        if (value == null) return null;
        if (!value.matches("[a-zA-Z0-9][a-zA-Z0-9.&_-]{0,31}")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid exchange or ticker code");
        }
        return value.toUpperCase(Locale.ROOT);
    }

    public record RangeResponse(List<MarketEvent> events, List<MarketEventRepository.SourceFreshness> sources, boolean truncated) {}
}
