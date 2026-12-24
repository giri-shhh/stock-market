package com.markews.data_ingestion.marketevents;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(MarketEventsController.class)
class MarketEventsControllerTest {
    @Autowired MockMvc http;
    @MockitoBean MarketEventRepository repository;

    @Test
    void returnsIsoCalendarDataAndSourceFreshnessWithFiltersAndCaps() throws Exception {
        Instant verified = Instant.parse("2026-12-05T02:30:00Z");
        var event = IndiaCalendarImport.parse(List.of("eventKey,source,title,category,referencePeriod,eventDate,timeIST,status,sourceUrl",
            "dec-2026,RBI,RBI MPC decision,MPC,,2026-12-05,,TENTATIVE,https://www.rbi.org.in/Scripts/FS_PressRelease.aspx?prid=62422"),
            verified).getFirst();
        when(repository.upcoming(any(), any(), eq(30), eq(100), eq(MarketEvent.Country.IN), eq(MarketEvent.Category.MPC)))
            .thenReturn(List.of(event));
        when(repository.freshness()).thenReturn(List.of(
            new MarketEventRepository.SourceFreshness(MarketEvent.Source.RBI, verified),
            new MarketEventRepository.SourceFreshness(MarketEvent.Source.BLS, null)));
        http.perform(get("/api/market-events?days=90&limit=500&country=IN&category=MPC"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.events[0].eventDate").value("2026-12-05"))
            .andExpect(jsonPath("$.events[0].displayDate").value("2026-12-05"))
            .andExpect(jsonPath("$.events[0].startsAt").doesNotHaveJsonPath())
            .andExpect(jsonPath("$.events[0].lastVerifiedAt").value("2026-12-05T02:30:00Z"))
            .andExpect(jsonPath("$.sources[0].lastSuccessfulSyncAt").value("2026-12-05T02:30:00Z"))
            .andExpect(jsonPath("$.sources[1].lastSuccessfulSyncAt").hasJsonPath());
    }

    @Test
    void appliesDefaultsAndRejectsInvalidQueryValues() throws Exception {
        http.perform(get("/api/market-events")).andExpect(status().isOk());
        verify(repository).upcoming(any(), any(), eq(7), eq(5), isNull(), isNull());
        http.perform(get("/api/market-events?days=0")).andExpect(status().isBadRequest());
        http.perform(get("/api/market-events?limit=abc")).andExpect(status().isBadRequest());
        http.perform(get("/api/market-events?country=GB")).andExpect(status().isBadRequest());
        http.perform(get("/api/market-events?category=OTHER")).andExpect(status().isBadRequest());
    }

    @Test
    void readsVisibleRangeWithMultipleGroupsAndNormalizedMarketFilters() throws Exception {
        var from = LocalDate.parse("2026-10-26");
        var to = LocalDate.parse("2026-12-07");
        var groups = List.of(MarketEvent.Group.MACRO, MarketEvent.Group.EXPIRIES);
        var instant = Instant.parse("2026-12-01T00:00:00Z");
        var event = MarketEventExpiryIngestion.event(MarketEventExpiryIngestion.Exchange.MCX, new MarketEventExpiryIngestion.Contract(
            "MCX_FO|123", "GOLD DEC FUT", "GOLD", LocalDate.parse("2026-12-02"), null), instant);
        when(repository.range(from, to, groups, MarketEvent.Impact.UNKNOWN, MarketEvent.Country.IN, "MCX", "GOLD", 2501))
            .thenReturn(List.of(event));
        http.perform(get("/api/market-events/range").param("from", from.toString()).param("to", to.toString())
                .param("groups", "MACRO,EXPIRIES").param("impact", "UNKNOWN").param("country", "IN")
                .param("exchange", "mcx").param("ticker", "gold"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.events[0].sourceEventId").value("MCX_FO|123"))
            .andExpect(jsonPath("$.events[0].timing").value("TIME_TBD"))
            .andExpect(jsonPath("$.events[0].instrumentIds[0]").value("MCX_FO|123"))
            .andExpect(jsonPath("$.events[0].group").value("EXPIRIES"))
            .andExpect(jsonPath("$.truncated").value(false));
        http.perform(get("/api/market-events/range?from=2026-10-01&to=2026-12-07")).andExpect(status().isBadRequest());
        http.perform(get("/api/market-events/range?from=2026-10-01&to=2026-10-01")).andExpect(status().isBadRequest());
        http.perform(get("/api/market-events/range?from=2026-10-01&to=2026-10-02&groups=OTHER")).andExpect(status().isBadRequest());
    }
}
