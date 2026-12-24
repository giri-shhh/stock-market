package com.markews.data_ingestion.marketevents;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.Instant;
import java.time.ZoneId;
import java.util.List;

@JsonInclude(JsonInclude.Include.NON_NULL)
public record MarketEvent(
    String eventKey, Source source, String sourceEventId, String title, Country country, Category category,
    String referencePeriod, String eventDate, Instant startsAt, String sourceTimezone, Status status,
    String sourceUrl, Instant lastVerifiedAt, String displayDate, Timing timing, Instant endsAt,
    String endDate, Impact impact, String exchange, String ticker, List<String> instrumentIds, ReleaseValues values
) {
    static final ZoneId IST = ZoneId.of("Asia/Kolkata");
    static final ZoneId EASTERN = ZoneId.of("America/New_York");

    enum Source {
        MOSPI(Group.MACRO), RBI(Group.CENTRAL_BANKS), BLS(Group.MACRO), FED(Group.CENTRAL_BANKS),
        NSE(Group.HOLIDAYS), BSE(Group.HOLIDAYS), MCX(Group.HOLIDAYS), NYSE(Group.HOLIDAYS),
        NASDAQ(Group.HOLIDAYS), MSCI(Group.INDEX_REBALANCES), EIA(Group.COMMODITIES), TCS(Group.EARNINGS),
        UPSTOX_NSE(Group.EXPIRIES), UPSTOX_BSE(Group.EXPIRIES), UPSTOX_MCX(Group.EXPIRIES);

        final Group group;
        Source(Group group) { this.group = group; }
    }

    public enum Country { IN, US, GLOBAL }
    public enum Group { MACRO, CENTRAL_BANKS, EARNINGS, COMMODITIES, EXPIRIES, HOLIDAYS, INDEX_REBALANCES }

    public enum Category {
        CPI(Group.MACRO, true), GDP(Group.MACRO, true), IIP(Group.MACRO), PMI(Group.MACRO), PPI(Group.MACRO),
        EMPLOYMENT(Group.MACRO, true), MPC(Group.CENTRAL_BANKS, true), FED_DECISION(Group.CENTRAL_BANKS, true),
        FED_MEETING(Group.CENTRAL_BANKS),
        FED_MINUTES(Group.CENTRAL_BANKS), EARNINGS(Group.EARNINGS), COMMODITIES(Group.COMMODITIES),
        EXPIRY(Group.EXPIRIES), HOLIDAY(Group.HOLIDAYS), INDEX_REBALANCE(Group.INDEX_REBALANCES);

        final Group group;
        final boolean highImpact;

        Category(Group group) { this(group, false); }
        Category(Group group, boolean highImpact) {
            this.group = group;
            this.highImpact = highImpact;
        }
    }

    enum Status { CONFIRMED, SCHEDULED, TENTATIVE, RESCHEDULED, CANCELLED }
    enum Timing { TIMED, ALL_DAY, TIME_TBD }
    public enum Impact { HIGH, MEDIUM, LOW, UNKNOWN }
    public record ReleaseValues(String actual, String forecast, String previous) {}

    public MarketEvent {
        if (timing == null) timing = startsAt == null ? Timing.TIME_TBD : Timing.TIMED;
        if (impact == null) impact = category.highImpact ? Impact.HIGH : Impact.UNKNOWN;
        if (sourceEventId == null) sourceEventId = eventKey.substring(eventKey.indexOf(':') + 1);
        instrumentIds = instrumentIds == null ? List.of() : List.copyOf(instrumentIds);
    }

    @com.fasterxml.jackson.annotation.JsonProperty
    public Group group() { return category.group; }

}
