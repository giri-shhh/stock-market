package com.markews.data_ingestion.fred;

import static org.hamcrest.Matchers.nullValue;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(FredTreasuryController.class)
@EnableConfigurationProperties(FredProperties.class)
class FredTreasuryControllerTest {
    private static final String PATH = "/api/v1/market/treasury-yields";

    @Autowired MockMvc http;
    @MockitoBean FredStore store;

    @Test
    void exposesPerSeriesDatesUnitsChangesAndUnavailableRowsFromStorage() throws Exception {
        var syncTime = Instant.parse("2026-11-28T00:00:10Z");
        when(store.read(FredSeries.DGS10)).thenReturn(new FredStore.Snapshot(List.of(
            observation("2026-11-25", "4.20"), observation("2026-11-27", "4.25")), syncTime, false));
        when(store.read(FredSeries.DGS2)).thenReturn(new FredStore.Snapshot(List.of(), null, false));
        when(store.read(FredSeries.T10Y2Y)).thenReturn(new FredStore.Snapshot(List.of(
            observation("2026-11-24", "-0.12"), observation("2026-11-25", "-0.08")), syncTime, true));

        http.perform(get(PATH)).andExpect(status().isOk())
            .andExpect(jsonPath("$[0].seriesId").value("DGS10"))
            .andExpect(jsonPath("$[0].source").value("FRED"))
            .andExpect(jsonPath("$[0].unit").value("PERCENT"))
            .andExpect(jsonPath("$[0].latest.date").value("2026-11-27"))
            .andExpect(jsonPath("$[0].previous.date").value("2026-11-25"))
            .andExpect(jsonPath("$[0].changeBps").value(5))
            .andExpect(jsonPath("$[0].history.length()").value(2))
            .andExpect(jsonPath("$[0].lastSuccessfulSyncAt").value("2026-11-28T00:00:10Z"))
            .andExpect(jsonPath("$[1].status").value("UNAVAILABLE"))
            .andExpect(jsonPath("$[1].latest").value(nullValue()))
            .andExpect(jsonPath("$[1].changeBps").value(nullValue()))
            .andExpect(jsonPath("$[2].unit").value("PERCENTAGE_POINTS"))
            .andExpect(jsonPath("$[2].latest.date").value("2026-11-25"))
            .andExpect(jsonPath("$[2].latest.value").value(-0.08))
            .andExpect(jsonPath("$[2].changeBps").value(4))
            .andExpect(jsonPath("$[2].status").value("DELAYED"));
    }

    @Test
    void returnsServiceUnavailableWhenStorageCannotBeRead() throws Exception {
        when(store.read(FredSeries.DGS10)).thenThrow(new DataAccessResourceFailureException("Database unavailable"));
        http.perform(get(PATH)).andExpect(status().isServiceUnavailable());
    }

    private static FredSeries.Observation observation(String date, String value) {
        return new FredSeries.Observation(LocalDate.parse(date), new BigDecimal(value));
    }
}
