package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;

import io.swagger.v3.oas.annotations.media.Schema;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.DayOfWeek;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.time.temporal.TemporalAdjusters;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import org.springframework.data.mongodb.core.mapping.Field;
import org.springframework.data.mongodb.core.mapping.FieldType;

final class UpstoxCommodityData {
    private UpstoxCommodityData() {}

    enum Transport { WEBSOCKET, REST_POLLING }
    enum Source { LAST_TRADE, UNTIMESTAMPED_QUOTE, CANDLE_CLOSE }
    enum Freshness { UPDATING, DELAYED, STALE, UNAVAILABLE }
    enum Health { DISABLED, CONNECTING, AVAILABLE, DEGRADED, AUTHORIZATION_REQUIRED, RATE_LIMITED, UNAVAILABLE }

    record QuoteData(@Field(targetType = FieldType.DECIMAL128) BigDecimal price,
                     @Field(targetType = FieldType.DECIMAL128) BigDecimal previousClose,
                     @Field(targetType = FieldType.DECIMAL128) BigDecimal open,
                     @Field(targetType = FieldType.DECIMAL128) BigDecimal high,
                     @Field(targetType = FieldType.DECIMAL128) BigDecimal low,
                     Long volume, Transport transport, Source source, Instant sourceTimestamp,
                     Instant receivedAt, Instant lastPriceChangeAt) {}

    @Schema(name = "UpstoxCommodityQuote", description = "Latest Upstox commodity price and ingestion metadata.")
    record Quote(long revision, String symbol, String displayName, String instrumentKey, String tradingSymbol,
                 String exchange, String segment, String assetClass, String provider, String currency, String unit,
                 BigDecimal price, BigDecimal previousClose, BigDecimal open, BigDecimal high, BigDecimal low,
                 BigDecimal change, BigDecimal changePercent, Long volume, Market marketStatus, Freshness dataStatus,
                 long providerRefreshIntervalSeconds, Transport transport, Source source, Instant sourceTimestamp,
                 Instant receivedAt, Instant lastSuccessfulFetchAt, Instant lastPriceChangeAt, Instant evaluatedAt) {}

    @Schema(name = "UpstoxCommodityStatus", description = "Upstox commodity feed and storage health.")
    record Status(Quote quote, Health providerStatus, Transport ingestionTransport, boolean websocketConnected, Schedule schedule,
                  boolean storageAvailable) {}

    @Schema(name = "UpstoxCommodityCandle", description = "OHLC bar with its start time and provider confirmation state.")
    record Candle(Instant timestamp,
                  @Field(targetType = FieldType.DECIMAL128) BigDecimal open,
                  @Field(targetType = FieldType.DECIMAL128) BigDecimal high,
                  @Field(targetType = FieldType.DECIMAL128) BigDecimal low,
                  @Field(targetType = FieldType.DECIMAL128) BigDecimal close,
                  Long volume, Long openInterest, boolean complete, Instant updatedAt) {}

    record History(String instrumentKey, String interval, String range, List<Candle> candles,
                   boolean pending, boolean partial) {}

    record Metrics(BigDecimal sessionChangePercent, BigDecimal oneHourChangePercent, BigDecimal dayChangePercent,
                   BigDecimal sevenDayChangePercent, BigDecimal distanceFromHighPercent,
                   BigDecimal distanceFromLowPercent, String direction, Instant asOf) {}

    enum Interval {
        MINUTE("1m", "minutes", 1, 28), FIVE_MINUTES("5m", "minutes", 5, 28),
        FIFTEEN_MINUTES("15m", "minutes", 15, 28), THIRTY_MINUTES("30m", "minutes", 30, 89),
        HOUR("1h", "hours", 1, 89), DAY("1d", "days", 1, 366),
        WEEK("1w", "weeks", 1, 366), MONTH("1mo", "months", 1, 366);

        final String id;
        final String unit;
        final int amount;
        final int batchDays;

        Interval(String id, String unit, int amount, int batchDays) {
            this.id = id;
            this.unit = unit;
            this.amount = amount;
            this.batchDays = batchDays;
        }

        static Interval parse(String id) {
            return Arrays.stream(values()).filter(value -> value.id.equals(id)).findFirst()
                    .orElseThrow(() -> new IllegalArgumentException("Unsupported candle interval"));
        }

        boolean intraday() {
            return ordinal() <= HOUR.ordinal();
        }

        Instant end(Instant start) {
            ZonedDateTime local = start.atZone(IST);
            return switch (unit) {
                case "minutes" -> start.plusSeconds(amount * 60L);
                case "hours" -> start.plusSeconds(amount * 3600L);
                case "days" -> local.plusDays(1).toInstant();
                case "weeks" -> local.plusWeeks(1).toInstant();
                case "months" -> local.plusMonths(1).toInstant();
                default -> throw new IllegalStateException("Invalid candle unit");
            };
        }

        LocalDate align(LocalDate from) {
            return switch (this) {
                case WEEK -> from.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
                case MONTH -> from.withDayOfMonth(1);
                default -> from;
            };
        }
    }

    enum Range {
        DAY("1D"), FIVE_DAYS("5D"), MONTH("1M"), THREE_MONTHS("3M"), SIX_MONTHS("6M"), YEAR("1Y");

        final String id;

        Range(String id) { this.id = id; }

        static Range parse(String id) {
            return Arrays.stream(values()).filter(value -> value.id.equals(id)).findFirst()
                    .orElseThrow(() -> new IllegalArgumentException("Unsupported candle range"));
        }

        LocalDate start(LocalDate today) {
            return switch (this) {
                case DAY -> today;
                case FIVE_DAYS -> today.minusDays(4);
                case MONTH -> today.minusMonths(1).plusDays(1);
                case THREE_MONTHS -> today.minusMonths(3).plusDays(1);
                case SIX_MONTHS -> today.minusMonths(6).plusDays(1);
                case YEAR -> today.minusYears(1).plusDays(1);
            };
        }
    }

    record Schedule(String start, String end, String tradingDays) {
        private static final DateTimeFormatter TIME = new DateTimeFormatterBuilder().parseCaseInsensitive()
                .appendPattern("h.mm a").toFormatter(Locale.ENGLISH);

        Market status(Instant at) {
            try {
                int local = weeklyMinute(at.atZone(IST).getDayOfWeek(), at.atZone(IST).toLocalTime());
                int opens = boundary(start);
                int closes = boundary(end);
                boolean within = opens < closes ? local >= opens && local < closes : local >= opens || local < closes;
                return within ? Market.UNKNOWN : Market.CLOSED;
            } catch (IllegalArgumentException | java.time.DateTimeException invalid) {
                return Market.UNKNOWN;
            }
        }

        private static int boundary(String value) {
            String[] fields = value.strip().split("\\s+", 2);
            if (fields.length != 2) throw new IllegalArgumentException("Missing session boundary");
            return weeklyMinute(DayOfWeek.valueOf(fields[1].toUpperCase(Locale.ROOT)),
                    LocalTime.parse(fields[0].replaceAll("(?i)(AM|PM)$", " $1"), TIME));
        }

        private static int weeklyMinute(DayOfWeek day, LocalTime time) {
            return (day.getValue() % 7) * 1440 + time.getHour() * 60 + time.getMinute();
        }
    }

    static Freshness freshness(QuoteData quote, Instant now, Duration cadence, Duration stale, Market market) {
        if (quote == null) return Freshness.UNAVAILABLE;
        if (market == Market.CLOSED || quote.sourceTimestamp() == null) return Freshness.DELAYED;
        Instant time = quote.source() == Source.CANDLE_CLOSE
                ? Interval.MINUTE.end(quote.sourceTimestamp()) : quote.sourceTimestamp();
        Duration age = Duration.between(time, now);
        if (age.compareTo(Duration.ofMinutes(-1)) < 0 || age.compareTo(stale) >= 0) return Freshness.STALE;
        return quote.source() == Source.CANDLE_CLOSE || age.compareTo(cadence.multipliedBy(2)) >= 0
                ? Freshness.DELAYED : Freshness.UPDATING;
    }

    static BigDecimal percent(BigDecimal value, BigDecimal reference) {
        return value == null || reference == null || reference.signum() <= 0 ? null
                : value.subtract(reference).movePointRight(2).divide(reference, 8, RoundingMode.HALF_UP);
    }
}
