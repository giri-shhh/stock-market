package com.markews.data_ingestion.mutualfunds;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Field;
import org.springframework.data.mongodb.core.mapping.FieldType;

final class MutualFundData {
    private MutualFundData() {}

    record Metadata(int schemeCode, String name, String fundHouse, String isin, String reinvestIsin,
                    String category, String subcategory, String plan, String option) {}
    record Category(String slug, String category, String subcategory, int schemeCount) {}
    record Observation(int schemeCode, String navDate, @Field(targetType = FieldType.DECIMAL128) BigDecimal nav,
                       Double dayChange) {}
    record Listing(Metadata metadata, Boolean active, Observation quote) {}
    record Facts(String structure, LocalDate launchDate, BigDecimal averageAumCrore, String aumPeriod,
                 LocalDate aumPeriodEnd) {}
    record ProviderDetail(Listing listing, Facts facts) {}
    record Holding(String name, String instrument, String sector, double weight, String stockSearchId) {}
    record HoldingStock(String isin, String symbol) {}
    record Holdings(int sourceSchemeCode, String sourceId, LocalDate asOf, List<Holding> items) {}
    record HoldingsCache(@Id int schemeCode, Instant fetchedAt, Holdings holdings, Boolean stockIdsParsed) {}
    record Risk(String from, String through, double volatility, double maxDrawdown) {}
    record Scheme(@Id int schemeCode, String name, String fundHouse, String isin, String reinvestIsin,
                  String category, String subcategory, String plan, String option, Boolean active,
                  String navDate, BigDecimal nav, Double dayChange, Double oneYear, Facts facts,
                  Instant factsFetchedAt, Instant historyFetchedAt, String historyThrough, Risk risk) {}
    record Row(int schemeCode, String name, String fundHouse, String isin, String reinvestIsin,
               String category, String subcategory, String plan, String option, Boolean active,
               String navDate, BigDecimal nav, Double dayChange, Double oneYear) {
        static Row from(Scheme scheme) {
            return new Row(scheme.schemeCode(), scheme.name(), scheme.fundHouse(), scheme.isin(), scheme.reinvestIsin(),
                scheme.category(), scheme.subcategory(), scheme.plan(), scheme.option(), scheme.active(),
                scheme.navDate(), scheme.nav(), scheme.dayChange(), scheme.oneYear());
        }
    }
    record Page(List<Row> items, long total, int page, int size, String latestNavDate, boolean catalogReady) {}
    record Point(String date, BigDecimal nav) {}
    record NavRange(BigDecimal low, BigDecimal high) {}
    record Performance(Double oneYear, Double threeYear, Double fiveYear, NavRange range, Risk risk) {}
    record Peers(int count, Double volatility, Double maxDrawdown) {}
    record Detail(Row fund, Facts facts, List<Point> history, Performance performance, Peers peers,
                  boolean cached) {}
}
