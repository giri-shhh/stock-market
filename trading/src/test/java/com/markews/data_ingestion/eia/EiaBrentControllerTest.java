package com.markews.data_ingestion.eia;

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
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(EiaBrentController.class)
class EiaBrentControllerTest {
    private static final String PATH = "/api/v1/market/crude/brent";

    @Autowired MockMvc http;
    @MockitoBean EiaBrentStore store;
    @MockitoBean EiaBrentClient client;

    @Test
    void returnsDateOnlyPricesAndSyncTime() throws Exception {
        var lastSync = Instant.parse("2026-11-18T02:00:00Z");
        var observation = new EiaBrentClient.Observation(LocalDate.parse("2026-11-17"), new BigDecimal("92.94"));
        when(store.read()).thenReturn(new EiaBrentStore.Snapshot(List.of(observation), lastSync, true));

        http.perform(get(PATH)).andExpect(status().isOk())
            .andExpect(jsonPath("$.latest.date").value("2026-11-17"))
            .andExpect(jsonPath("$.latest.value").value(92.94))
            .andExpect(jsonPath("$.previous").value(nullValue()))
            .andExpect(jsonPath("$.unit").value("USD/bbl"))
            .andExpect(jsonPath("$.lastSuccessfulSyncAt").value("2026-11-18T02:00:00Z"))
            .andExpect(jsonPath("$.status").value("DELAYED"));
        http.perform(get(PATH + "/history?range=1M")).andExpect(status().isOk())
            .andExpect(jsonPath("$[0].date").value("2026-11-17"));
        http.perform(get(PATH + "/history?range=2H")).andExpect(status().isBadRequest());
    }

    @Test
    void returnsAnExplicitUnavailableStateBeforeTheFirstSync() throws Exception {
        when(store.read()).thenReturn(new EiaBrentStore.Snapshot(List.of(), null, false));

        http.perform(get(PATH)).andExpect(status().isOk())
            .andExpect(jsonPath("$.status").value("UNAVAILABLE"))
            .andExpect(jsonPath("$.latest").value(nullValue()))
            .andExpect(jsonPath("$.lastSuccessfulSyncAt").value(nullValue()));
    }
}
