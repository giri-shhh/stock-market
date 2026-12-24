package com.markews.data_ingestion.delta;

import static com.markews.data_ingestion.delta.DeltaMarketData.*;

import java.time.Instant;
import java.util.Comparator;
import java.util.List;

import org.springframework.stereotype.Component;

@Component
class DeltaCatalog {
    private final DeltaClient client;
    private List<Product> products;
    private Instant updatedAt;
    private Instant refreshAt = Instant.EPOCH;
    private boolean stale;

    DeltaCatalog(DeltaClient client) { this.client = client; }

    synchronized Listing listing(String underlying, Instant now) {
        if (!now.isBefore(refreshAt)) {
            try {
                products = client.products();
                updatedAt = Instant.now();
                stale = false;
                refreshAt = updatedAt.plusSeconds(90);
            } catch (RuntimeException failure) {
                stale = true;
                refreshAt = Instant.now().plusSeconds(3);
            }
        }
        if (products == null) throw new IllegalStateException("Delta product catalog unavailable");
        var active = products.stream().filter(p -> p.underlying().equals(underlying) && p.active(now)).toList();
        var expiries = active.stream().filter(Product::option).filter(p -> p.strike() != null)
            .map(Product::expiry).distinct().sorted().toList();
        return new Listing(new Catalog(VENUE, underlying, expiries, active.stream().anyMatch(p -> !p.option()),
            updatedAt, stale), active);
    }

    record Listing(Catalog catalog, List<Product> active) {
        List<Product> select(Selection key) {
            if (key.options()) return active.stream()
                .filter(p -> p.option() && key.expiry().equals(p.expiry()) && p.strike() != null).toList();
            return active.stream().filter(p -> !p.option())
                .filter(p -> !key.chart() || p.id() == key.productId())
                .sorted(Comparator.comparing((Product p) -> !p.perpetual())
                    .thenComparing(Product::expiry, Comparator.nullsFirst(Comparator.naturalOrder()))
                    .thenComparing(Product::symbol)).toList();
        }
    }
}
