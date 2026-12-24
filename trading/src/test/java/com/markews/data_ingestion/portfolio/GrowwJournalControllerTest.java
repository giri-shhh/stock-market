package com.markews.data_ingestion.portfolio;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.server.ResponseStatusException;

class GrowwJournalControllerTest {
    private final PortfolioAccess access = mock(PortfolioAccess.class);
    private final PortfolioProviders providers = mock(PortfolioProviders.class);
    private final MongoTemplate mongo = mock(MongoTemplate.class);
    private final GrowwJournalController controller = new GrowwJournalController(access, providers, mongo);
    private final PortfolioAccess.Connection connection =
            new PortfolioAccess.Connection(PortfolioData.Broker.GROWW, "primary", null, null, null);

    @Test
    void archivesVerifiedFillsAndFlagsPartialHistory() throws Exception {
        var date = LocalDate.now(PortfolioData.IST);
        var source = new GrowwJournalController.Source("owner", connection);
        var fill = new GrowwPortfolio.Execution("T", "B", date.atStartOfDay(PortfolioData.IST).toInstant(),
                "ABC", "NSE", "FNO", "NRML", "BUY", 65, "36.85");
        when(providers.enabled(connection)).thenReturn(true);
        when(providers.executions(connection)).thenReturn(
                new GrowwPortfolio.ExecutionBatch(List.of(fill), PortfolioData.SyncFailure.INVALID_RESPONSE));
        assertThat(controller.history(source, date).stale()).isTrue();
        verify(mongo).upsert(any(Query.class), any(Update.class),
                eq(GrowwJournalController.Archive.class), eq("groww_executions"));
    }

    @Test
    void confinesHistoryToOwnerAndAvoidsBrokerCallsForPastDates() {
        var response = new MockHttpServletResponse();
        when(access.authenticate("token")).thenReturn(new PortfolioAccess.Owner("owner", false, List.of(connection)));
        assertThatThrownBy(() -> controller.source("token", "GROWW:other", response))
                .isInstanceOf(ResponseStatusException.class);
        var source = controller.source("token", "GROWW:primary", response);
        assertThat(response.getHeader("Cache-Control")).isEqualTo("no-store");
        assertThat(controller.history(source, LocalDate.of(2020, 1, 1)).stale()).isFalse();
        verifyNoInteractions(providers);
        assertThat(controller.history(source, LocalDate.now(PortfolioData.IST)).stale()).isTrue();
    }
}
