package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.time.Instant;
import java.time.LocalDate;
import java.util.Comparator;
import java.util.List;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@Tag(name = "Trade Journal")
@SecurityRequirement(name = "PortfolioSession")
@RestController
@RequestMapping("/api/v1/portfolio/journal/groww")
class GrowwJournalController {
    private final PortfolioAccess access;
    private final PortfolioProviders providers;
    private final MongoTemplate mongo;

    GrowwJournalController(PortfolioAccess access, PortfolioProviders providers, MongoTemplate mongo) {
        this.access = access;
        this.providers = providers;
        this.mongo = mongo;
    }

    record Source(String owner, PortfolioAccess.Connection connection) {}

    @ModelAttribute("source")
    Source source(@Parameter(hidden = true) @RequestHeader(PortfolioAccess.SESSION_HEADER) String token,
            @Parameter(description = "Authorized Groww account") @RequestParam String account,
            HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
        var owner = access.authenticate(token);
        var connection = owner.accounts().stream().filter(c -> !owner.demo() && c.provider() == Broker.GROWW
                && account.equals("GROWW:" + c.accountId())).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN));
        return new Source(PortfolioAccess.ownerKey(owner), connection);
    }

    @Operation(summary = "List Groww positions", description = "Read nonzero positions for the selected journal account.")
    @ApiResponse(responseCode = "200", description = "Open Groww positions")
    @GetMapping("/positions")
    List<Position> positions(@Parameter(hidden = true) @ModelAttribute(value="source", binding=false) Source source) {
        try {
            if (providers.enabled(source.connection())) {
                var snapshot = providers.fetch(source.connection(), Scope.POSITIONS, Instant.now());
                snapshot.validate(Scope.POSITIONS);
                return snapshot.positions().stream().filter(p -> p.quantity().signum() != 0).toList();
            }
        } catch (Exception failure) {
            if (failure instanceof InterruptedException) Thread.currentThread().interrupt();
        }
        throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "Check Groww access in Portfolio connections.");
    }

    record Archive(String id, GrowwPortfolio.Execution fill) {}
    record History(List<GrowwPortfolio.Execution> fills, boolean stale) {}

    @Scheduled(cron = "${portfolio.groww.journal-cron:0 45 15 * * MON-FRI}", zone = "Asia/Kolkata")
    void captureDay() {
        for (var owner : access.owners()) {
            if (owner.demo()) continue;
            for (var c : owner.accounts()) {
                if (c.provider() == Broker.GROWW && providers.enabled(c)) {
                    var source = new Source(PortfolioAccess.ownerKey(owner), c);
                    if (history(source, LocalDate.now(IST)).stale())
                        org.slf4j.LoggerFactory.getLogger(getClass()).warn("Groww execution sync incomplete");
                }
            }
        }
    }

    @Operation(summary = "Load Groww executions", description = "Refresh the current trading day or read archived executions.")
    @ApiResponse(responseCode = "200", description = "Ordered fills and their freshness status")
    @PostMapping(value="/history", consumes="application/json")
    History history(@Parameter(hidden = true) @ModelAttribute(value="source", binding=false) Source source,
            @Parameter(description = "Trading date in India") @RequestParam LocalDate date) {
        String prefix = source.owner() + "|" + source.connection().accountId() + "|";
        boolean stale = false;
        if (date.equals(LocalDate.now(IST))) {
            try {
                if (!providers.enabled(source.connection())) throw new IllegalStateException();
                var batch = providers.executions(source.connection());
                stale = batch.failure() != null;
                for (var fill : batch.fills()) {
                    String day = prefix + fill.time().atZone(IST).toLocalDate();
                    String id = day + "|" + fill.segment() + "|" + fill.orderId() + "|" + fill.id();
                    mongo.upsert(query(where("_id").is(id)), new Update().set("day", day).set("fill", fill),
                            Archive.class, "groww_executions");
                }
            } catch (Exception failure) {
                if (failure instanceof InterruptedException) Thread.currentThread().interrupt();
                org.slf4j.LoggerFactory.getLogger(getClass()).warn("Groww journal sync failed ({})",
                        failure.getClass().getSimpleName());
                stale = true;
            }
        }
        var fills = mongo.find(query(where("day").is(prefix + date)), Archive.class, "groww_executions")
                .stream().map(Archive::fill).sorted(Comparator.comparing(GrowwPortfolio.Execution::time)).toList();
        return new History(fills, stale);
    }
}
