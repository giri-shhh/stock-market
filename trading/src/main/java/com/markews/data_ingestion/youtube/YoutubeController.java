package com.markews.data_ingestion.youtube;

import static com.markews.data_ingestion.youtube.YoutubeStore.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import io.micrometer.core.instrument.MeterRegistry;
import java.time.*;
import java.util.*;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.util.regex.Pattern;
import org.bson.Document;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import reactor.core.publisher.Mono;

@RestController
@Tag(name = "Market TV")
@RequestMapping("/api/youtube")
class YoutubeController {
    record Card(String videoId, String title, String thumbnailUrl, String channelId, String channelName,
                String channelThumbnail, Instant publishedAt, Long durationSeconds, Long viewCount,
                String liveBroadcastContent, Long concurrentViewers, Instant scheduledStartTime,
                List<String> categories, List<String> relatedSymbols, String language) {}
    record Page(List<Card> items, String nextCursor) {}
    record Dashboard(List<Card> live, Page latest, List<String> categories) {}
    record Filters(String category, String channelId, String symbol, String language, Boolean live, String cursor,
                   Integer size, String sort, String q, Instant since, String ids) {}

    private final YoutubeStore store;
    private final MeterRegistry metrics;
    private final Mono<Dashboard> cached;

    YoutubeController(YoutubeStore store, MeterRegistry metrics) {
        this.store = store;
        this.metrics = metrics;
        cached = Mono.defer(() -> {
            metrics.counter("youtube.dashboard.cache.misses").increment();
            return Mono.zip(page(new Filters(null,null,null,null,true,null,24,null,null,null,null)),
                    page(new Filters(null,null,null,null,false,null,30,null,null,null,null)),
                    (live, latest) -> new Dashboard(diverse(live.items()),
                            new Page(diverse(latest.items()), latest.nextCursor()), categories()));
        }).cache(v -> Duration.ofSeconds(30), e -> Duration.ZERO, () -> Duration.ZERO);
    }

    static List<Card> diverse(List<Card> cards) {
        var groups = new LinkedHashMap<String, ArrayDeque<Card>>();
        cards.forEach(card -> groups.computeIfAbsent(card.channelId(), ignored -> new ArrayDeque<>()).add(card));
        var output = new ArrayList<Card>();
        while (output.size() < cards.size())
            groups.values().forEach(queue -> { if (!queue.isEmpty()) output.add(queue.removeFirst()); });
        return output;
    }

    @Operation(summary = "Market TV dashboard", description = "Locally cached live and recent videos grouped for the dashboard.")
    @ApiResponse(responseCode = "200", description = "Live broadcasts, latest page and category names")
    @GetMapping("/dashboard")
    Mono<Dashboard> dashboard() {
        metrics.counter("youtube.dashboard.cache.requests").increment();
        return cached;
    }

    @Operation(summary = "List video categories", description = "Available Market TV classifications.")
    @ApiResponse(responseCode = "200", description = "Category codes")
    @GetMapping("/categories")
    List<String> categories() { return YoutubeClassifier.CATEGORIES; }

    @Operation(summary = "List channels", description = "Enabled financial channels in priority order.")
    @ApiResponse(responseCode = "200", description = "Synchronized channels")
    @GetMapping("/channels")
    Mono<List<ChannelInfo>> channels() { return store.channels().collectList(); }

    @Operation(summary = "Video details", description = "Read a stored public, embeddable video.")
    @ApiResponse(responseCode = "200", description = "Stored metadata and market labels")
    @GetMapping("/videos/{videoId}")
    Mono<Document> detail(@Parameter(description = "YouTube video identifier") @PathVariable String videoId) {
        check(validId(videoId));
        return store.db.findOne(query(store.visible().and("videoId").is(videoId)), Document.class, VIDEOS)
                .switchIfEmpty(Mono.error(new ResponseStatusException(HttpStatus.NOT_FOUND)));
    }

    @Operation(summary = "Browse Market TV", description = "Filter local metadata. Pass the returned cursor with unchanged filters. Search requires q.")
    @ApiResponse(responseCode = "200", description = "Video page and next cursor")
    @io.swagger.v3.oas.annotations.Parameters({
        @Parameter(name = "category", in = io.swagger.v3.oas.annotations.enums.ParameterIn.QUERY, description = "Market TV category"),
        @Parameter(name = "channelId", in = io.swagger.v3.oas.annotations.enums.ParameterIn.QUERY, description = "YouTube channel ID"),
        @Parameter(name = "symbol", in = io.swagger.v3.oas.annotations.enums.ParameterIn.QUERY, description = "Instrument symbol"),
        @Parameter(name = "language", in = io.swagger.v3.oas.annotations.enums.ParameterIn.QUERY, description = "Language code"),
        @Parameter(name = "live", in = io.swagger.v3.oas.annotations.enums.ParameterIn.QUERY, description = "Only active streams if true, exclude them if false"),
        @Parameter(name = "cursor", in = io.swagger.v3.oas.annotations.enums.ParameterIn.QUERY, description = "Previous page continuation"),
        @Parameter(name = "size", in = io.swagger.v3.oas.annotations.enums.ParameterIn.QUERY, description = "Page size from 1 to 50"),
        @Parameter(name = "sort", in = io.swagger.v3.oas.annotations.enums.ParameterIn.QUERY, description = "latest or views"),
        @Parameter(name = "q", in = io.swagger.v3.oas.annotations.enums.ParameterIn.QUERY, description = "Literal search text, up to 100 characters"),
        @Parameter(name = "since", in = io.swagger.v3.oas.annotations.enums.ParameterIn.QUERY, description = "Earliest publication time in ISO 8601"),
        @Parameter(name = "ids", in = io.swagger.v3.oas.annotations.enums.ParameterIn.QUERY, description = "Up to 100 comma-separated video IDs")
    })
    @GetMapping({"/videos", "/videos/symbol/{ticker}", "/live", "/search"})
    Mono<Page> videos(@Parameter(hidden = true) @ModelAttribute Filters filters,
                      @Parameter(description = "Instrument symbol") @PathVariable(required = false) String ticker,
                      jakarta.servlet.http.HttpServletRequest request) {
        String path = request.getRequestURI();
        if (path.endsWith("/search")) check(filters.q() != null && !filters.q().isBlank());
        return page(new Filters(filters.category(), filters.channelId(), ticker == null ? filters.symbol() : ticker,
                filters.language(), path.endsWith("/live") ? Boolean.TRUE : filters.live(), filters.cursor(),
                filters.size(), filters.sort(), filters.q(), filters.since(), filters.ids()));
    }

    private static void check(boolean ok) {
        if (!ok) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid Market TV filter");
    }

    private static boolean validId(String id) { return id.matches("[A-Za-z0-9_-]{11}"); }

    static Criteria cursor(String field, String cursor) {
        String[] fields = cursor.split(":", -1);
        check(fields.length == 3 && fields[0].equals(field) && validId(fields[2]) && fields[1].matches("-?[0-9]{1,18}"));
        long value = Long.parseLong(fields[1]);
        Object key = field.equals("publishedAt") ? Instant.ofEpochMilli(value) : value;
        return new Criteria().orOperator(where(field).lt(key), where(field).is(key).and("videoId").lt(fields[2]));
    }

    Mono<Page> page(Filters f) {
        int size = f.size() == null ? 24 : f.size();
        check(size >= 1 && size <= 50);
        check(f.sort() == null || Set.of("latest", "views").contains(f.sort()));
        String field = "views".equals(f.sort()) ? "viewsSort" : "publishedAt";
        var criteria = new ArrayList<Criteria>();
        criteria.add(store.visible());
        if (f.ids() == null && f.q() == null && f.symbol() == null) criteria.add(where("financial").is(true));
        if (f.channelId() != null) {
            check(f.channelId().matches("UC[A-Za-z0-9_-]{22}"));
            criteria.add(where("channelId").is(f.channelId()));
        }
        if (f.category() != null) {
            String category = f.category().toUpperCase(Locale.ROOT);
            check(categories().contains(category));
            criteria.add(where("categories").is(category));
        }
        if (f.live() != null) criteria.add(f.live() ? where("liveBroadcastContent").is("live")
                : where("liveBroadcastContent").ne("live"));
        if (f.symbol() != null) {
            check(f.symbol().matches("[\\w.&-]{1,32}"));
            criteria.add(where("relatedSymbols").is(f.symbol().toUpperCase(Locale.ROOT)));
        }
        if (f.language() != null) {
            check(f.language().matches("[a-zA-Z-]{2,20}"));
            criteria.add(where("language").regex("^" + Pattern.quote(f.language()) + "(-|$)", "i"));
        }
        if (f.since() != null) criteria.add(where("publishedAt").gte(f.since()));
        if (f.ids() != null) {
            var ids = Arrays.asList(f.ids().split(","));
            check(!ids.isEmpty() && ids.size() <= 100 && ids.stream().allMatch(YoutubeController::validId));
            criteria.add(where("videoId").in(ids));
        }
        if (f.q() != null) {
            check(!f.q().isBlank() && f.q().length() <= 100);
            String term = Pattern.quote(f.q().trim());
            criteria.add(new Criteria().orOperator(where("title").regex(term, "i"), where("description").regex(term, "i"),
                    where("channelName").regex(term, "i"), where("relatedSymbols").is(f.q().trim().toUpperCase(Locale.ROOT))));
        }
        if (f.cursor() != null) criteria.add(cursor(field, f.cursor()));
        var query = query(new Criteria().andOperator(criteria)).with(Sort.by(field, "videoId").descending()).limit(size + 1);
        query.fields().exclude("description");
        return store.db.find(query, Card.class, VIDEOS).collectList().map(cards -> {
            if (cards.size() <= size) return new Page(cards, null);
            var last = cards.get(size - 1);
            long value = field.equals("publishedAt") ? last.publishedAt().toEpochMilli()
                    : Objects.requireNonNullElse(last.viewCount(), -1L);
            return new Page(cards.subList(0, size), field + ":" + value + ":" + last.videoId());
        });
    }
}
