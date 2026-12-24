package com.markews.data_ingestion.portfolio;

import com.markews.data_ingestion.observability.TraceTasks;

import static com.markews.data_ingestion.portfolio.ChartOrders.*;
import static com.markews.data_ingestion.portfolio.PortfolioAccess.SESSION_HEADER;

import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Tag(name = "Chart orders")
@SecurityRequirement(name = "PortfolioSession")
@RestController
@RequestMapping("/api/v1/portfolio/chart-orders")
class ChartOrderController {
    private final PortfolioAccess access;
    private final ChartOrderService orders;
    private final OrderMarket market;

    ChartOrderController(PortfolioAccess access, ChartOrderService orders, OrderMarket market) {
        this.access = access;
        this.orders = orders;
        this.market = market;
    }

    @ModelAttribute
    void privacy(HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
    }

    @Operation(summary = "List accounts", description = "Return enabled trading modes for the authenticated owner.")
    @ApiResponse(responseCode = "200", description = "Trading accounts and modes")
    @GetMapping("/accounts")
    List<Account> accounts(@Parameter(hidden = true) @RequestHeader(SESSION_HEADER) String session) {
        return orders.accounts(access.authenticate(session));
    }

    @Operation(summary = "Get instrument rules", description = "Read tick size and lot size for an eligible paper instrument.")
    @ApiResponse(responseCode = "200", description = "Instrument master data")
    @GetMapping("/instrument")
    Instrument instrument(@Parameter(hidden = true) @RequestHeader(SESSION_HEADER) String session,
                 @Parameter(description = "Upstox instrument key") @RequestParam String key) {
        access.authenticate(session);
        var asset = market.instrument(key);
        check(asset.eligible(java.time.Instant.now()), "Unsupported or expired instrument.");
        return asset;
    }

    @Operation(summary = "Submit confirmed instruction", description = "Validate the current book version and apply a single idempotent command.")
    @ApiResponse(responseCode = "200", description = "Confirmed account state")
    @PostMapping("/command")
    Book command(@Parameter(hidden = true) @RequestHeader(SESSION_HEADER) String session,
                 @Parameter(description = "Authorized trading mode") @RequestParam Mode mode,
                 @Parameter(description = "Account returned by the accounts endpoint") @RequestParam String account,
                 @RequestBody Command command) {
        return orders.read(access.authenticate(session), new Account(account, mode), command);
    }

    @Operation(summary = "Get order snapshot", description = "Read the latest positions, orders and executions in the authorized account.")
    @ApiResponse(responseCode = "200", description = "Order book")
    @GetMapping("/snapshot")
    Book snapshot(@Parameter(hidden = true) @RequestHeader(SESSION_HEADER) String session,
                 @Parameter(description = "Authorized trading mode") @RequestParam Mode mode,
                 @Parameter(description = "Account returned by the accounts endpoint") @RequestParam String account,
                  @Parameter(description = "Filter by instrument key") @RequestParam(required = false) String key) {
        var state = orders.read(access.authenticate(session), new Account(account, mode), null);
        if (key == null) return state;
        return new Book(account, mode, state.version(), state.positions().stream().filter(p -> p.instrument().key().equals(key)).toList(),
                state.orders().stream().filter(o -> o.instrument().key().equals(key)).toList(),
                state.executions().stream().filter(e -> e.instrument().key().equals(key)).toList());
    }

    static Map<String, Object> delta(Book last, Book book) {
        var data = new LinkedHashMap<String, Object>();
        data.put("account", book.account());
        data.put("mode", book.mode());
        data.put("version", book.version());
        data.put("previous", last.version());
        if (!book.orders().equals(last.orders())) data.put("orders", book.orders());
        if (!book.positions().equals(last.positions())) data.put("positions", book.positions());
        if (!book.executions().equals(last.executions())) data.put("executions", book.executions());
        return data;
    }

    @Operation(summary = "Stream order changes", description = "Start with a full snapshot and follow with versioned collection updates.")
    @ApiResponse(responseCode = "200", description = "Authenticated order event stream")
    @GetMapping(value = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    SseEmitter stream(@Parameter(hidden = true) @RequestHeader(SESSION_HEADER) String session,
                 @Parameter(description = "Authorized trading mode") @RequestParam Mode mode,
                 @Parameter(description = "Account returned by the accounts endpoint") @RequestParam String account) throws IOException {
        var first = snapshot(session, mode, account, null);
        var emitter = new SseEmitter(0L);
        var closed = new AtomicBoolean();
        emitter.onCompletion(() -> closed.set(true));
        emitter.onTimeout(() -> closed.set(true));
        emitter.onError(error -> closed.set(true));
        emitter.send(SseEmitter.event().name("snapshot").id(Long.toString(first.version())).data(first));
        TraceTasks.startVirtual(() -> {
            var last = first;
            try {
                int idle = 0;
                while (!closed.get()) {
                    Thread.sleep(1000);
                    var next = snapshot(session, mode, account, null);
                    if (next.version() > last.version()) {
                        emitter.send(SseEmitter.event().name("update").id(Long.toString(next.version())).data(delta(last, next)));
                        last = next;
                        idle = 0;
                    } else if (++idle >= 12) {
                        emitter.send(SseEmitter.event().comment("heartbeat"));
                        idle = 0;
                    }
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } catch (IOException | RuntimeException disconnected) {
                // Reconnect with a fresh authenticated snapshot.
            } finally {
                emitter.complete();
            }
        });
        return emitter;
    }

    @ExceptionHandler(org.springframework.dao.OptimisticLockingFailureException.class)
    ProblemDetail stale() {
        return ProblemDetail.forStatusAndDetail(org.springframework.http.HttpStatus.CONFLICT, "Book changed. Refresh before trading.");
    }

    @ExceptionHandler(ResponseStatusException.class)
    ProblemDetail status(ResponseStatusException error) { return error.getBody(); }
}
