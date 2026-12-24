package com.markews.data_ingestion.youtube;

import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;
import com.markews.data_ingestion.portfolio.PortfolioAccess;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import jakarta.servlet.http.HttpServletResponse;
import java.util.*;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.bson.Document;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import reactor.core.publisher.Mono;

@RestController
@Tag(name = "Market TV")
@RequestMapping("/api/youtube")
@SecurityRequirement(name = "PortfolioSession")
class YoutubeAdminController {
    private final PortfolioAccess access;
    private final YoutubeSyncService sync;
    private final YoutubeQuotaService quota;

    YoutubeAdminController(PortfolioAccess access, YoutubeSyncService sync, YoutubeQuotaService quota) {
        this.access = access;
        this.sync = sync;
        this.quota = quota;
    }

    @ModelAttribute
    void authorize(@RequestHeader(name = PortfolioAccess.SESSION_HEADER, required = false) String session,
                   HttpServletResponse response) {
        response.setHeader("Cache-Control", "private, no-store");
        access.requireAdmin(session, quota.config.getAdminOwners(), "Market TV");
    }

    @Operation(summary = "Request video synchronization", description = "Attempt one immediate pass within the shared quota and lease.")
    @ApiResponse(responseCode = "202", description = "Sync requested")
    @PostMapping("/sync")
    @ResponseStatus(HttpStatus.ACCEPTED)
    Map<String, Boolean> sync() {
        sync.tickManual();
        return Map.of("accepted", true);
    }

    @Operation(summary = "Inspect sync status", description = "Last attempt and next scheduled execution for each job.")
    @ApiResponse(responseCode = "200", description = "Synchronization checkpoints")
    @GetMapping("/sync/status")
    Mono<List<Document>> status() {
        return quota.db.find(query(where("syncType").exists(true)), Document.class, YoutubeStore.SYNC).collectList();
    }

    @Operation(summary = "Inspect YouTube quota", description = "Pacific day budget, projections and measured usage.")
    @ApiResponse(responseCode = "200", description = "Quota details")
    @GetMapping("/quota")
    Mono<Map<String, Object>> quota() {
        var limits = new EnumMap<YoutubeQuotaService.Bucket, Integer>(YoutubeQuotaService.Bucket.class);
        for (var bucket : YoutubeQuotaService.Bucket.values()) limits.put(bucket, quota.limit(bucket));
        return quota.db.find(query(where("quotaDate").is(YoutubeQuotaService.today().toString())),
                Document.class, YoutubeQuotaService.USAGE).collectList().map(usage -> Map.of("usage", usage,
                        "usableLimits", limits, "reset", YoutubeQuotaService.reset(), "projectedDaily", quota.plan()));
    }
}
