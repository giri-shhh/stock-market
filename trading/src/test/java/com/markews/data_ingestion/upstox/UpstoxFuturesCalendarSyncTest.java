package com.markews.data_ingestion.upstox;

import static org.assertj.core.api.Assertions.assertThat;

import com.markews.data_ingestion.marketevents.MarketEventExpiryIngestion.Contract;
import com.markews.data_ingestion.marketevents.MarketEventExpiryIngestion.Exchange;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Set;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class UpstoxFuturesCalendarSyncTest {
    @Test
    void usesInstrumentExpiryDatesForTrackedIndexAndEquityFutures() throws Exception {
        long expiry = Instant.parse("2026-12-28T18:29:59Z").toEpochMilli();
        var rows = new JsonMapper().readTree("""
            [
              {"instrument_type":"FUT","exchange":"NSE","segment":"NSE_FO","underlying_key":"NSE_INDEX|Nifty 50",
               "instrument_key":"NSE_FO|112","trading_symbol":"NIFTY DEC FUT","underlying_symbol":"NIFTY","expiry":%1$d},
              {"instrument_type":"FUT","exchange":"NSE","segment":"NSE_FO","underlying_key":"NSE_EQ|TCS",
               "instrument_key":"NSE_FO|113","trading_symbol":"TCS DEC FUT","underlying_symbol":"TCS","expiry":%1$d},
              {"instrument_type":"CE","exchange":"NSE","segment":"NSE_FO","underlying_key":"NSE_INDEX|Nifty 50",
               "instrument_key":"NSE_FO|114","trading_symbol":"NIFTY CALL","underlying_symbol":"NIFTY","expiry":%1$d},
              {"instrument_type":"FUT","exchange":"NSE","segment":"NSE_FO","underlying_key":"NSE_EQ|OTHER",
               "instrument_key":"NSE_FO|115","trading_symbol":"OTHER DEC FUT","underlying_symbol":"OTHER","expiry":%1$d}
            ]
            """.formatted(expiry));

        assertThat(UpstoxFuturesCalendarSync.contracts(rows, Exchange.NSE, Set.of("NSE_INDEX|Nifty 50", "NSE_EQ|TCS")))
            .containsExactly(
                new Contract("NSE_FO|112", "NIFTY DEC FUT", "NIFTY", LocalDate.parse("2026-12-28"), "NSE_INDEX|Nifty 50"),
                new Contract("NSE_FO|113", "TCS DEC FUT", "TCS", LocalDate.parse("2026-12-28"), "NSE_EQ|TCS"));
    }
}
