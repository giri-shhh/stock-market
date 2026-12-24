package com.markews.data_ingestion.portfolio;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Clock;
import java.util.List;

import com.markews.data_ingestion.upstox.UpstoxIpos;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import tools.jackson.databind.json.JsonMapper;

class IpoApplicationsControllerTest {
    private static final String ROOT = "/api/v1/portfolio/";
    private final MockEnvironment env = new MockEnvironment().withProperty("FIRST_PIN", "1234")
            .withProperty("SECOND_PIN", "5678").withProperty("FIRST_UPSTOX", "first-oauth")
            .withProperty("SECOND_UPSTOX", "second-oauth");
    private final PortfolioAccess access = new PortfolioAccess(JsonMapper.builder().build(), env, """
            {"alice":{"pinEnv":"FIRST_PIN","accounts":[{"provider":"UPSTOX","accountId":"primary","tokenEnv":"FIRST_UPSTOX"}]},
             "bob":{"pinEnv":"SECOND_PIN","accounts":[{"provider":"UPSTOX","accountId":"primary","tokenEnv":"SECOND_UPSTOX"},
                                                    {"provider":"UPSTOX","accountId":"secondary","tokenEnv":"SECOND_UPSTOX"}]}}
            """, false, "", Clock.systemUTC());
    private final UpstoxIpos ipos = mock(UpstoxIpos.class);
    private final org.springframework.test.web.servlet.MockMvc http =
            MockMvcBuilders.standaloneSetup(new IpoApplicationsController(access, ipos)).build();

    @Test
    void documentAdministrationRequiresAnExplicitOwnerGrant() {
        var allowed = java.util.Set.of("alice");
        org.junit.jupiter.api.Assertions.assertThrows(org.springframework.web.server.ResponseStatusException.class,
                () -> access.requireDocumentAdmin(null, allowed));
        var denied = org.junit.jupiter.api.Assertions.assertThrows(org.springframework.web.server.ResponseStatusException.class,
                () -> access.requireDocumentAdmin(access.unlock("5678").token(), allowed));
        org.assertj.core.api.Assertions.assertThat(denied.getStatusCode().value()).isEqualTo(403);
        access.requireDocumentAdmin(access.unlock("1234").token(), allowed);
    }

    @Test
    void authenticatesBeforeAnyUpstoxRequestAndHonorsAccountScope() throws Exception {
        http.perform(get(ROOT + "ipo-accounts")).andExpect(status().isUnauthorized())
                .andExpect(header().string("Cache-Control", "private, no-store"));
        http.perform(get(ROOT + "ipo-applications").param("account", "UPSTOX:primary"))
                .andExpect(status().isUnauthorized());

        String session = access.unlock("1234").token();
        http.perform(get(ROOT + "ipo-accounts").header(PortfolioAccess.SESSION_HEADER, session))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0]").value("UPSTOX:primary"))
                .andExpect(jsonPath("$[1]").doesNotExist());
        http.perform(get(ROOT + "ipo-applications").param("account", "UPSTOX:secondary")
                        .header(PortfolioAccess.SESSION_HEADER, session))
                .andExpect(status().isNotFound());
        verifyNoInteractions(ipos);
    }

    @Test
    void twoOwnersWithTheSameAccountLabelAlwaysUseTheirOwnCredentials() throws Exception {
        when(ipos.applications("first-oauth", 1, 10)).thenReturn(page("FIRST"));
        when(ipos.applications("second-oauth", 1, 10)).thenReturn(page("SECOND"));
        String alice = access.unlock("1234").token();
        String bob = access.unlock("5678").token();

        for (var session : List.of(alice, bob, alice)) {
            http.perform(get(ROOT + "ipo-applications").param("account", "UPSTOX:primary")
                            .header(PortfolioAccess.SESSION_HEADER, session))
                    .andExpect(status().isOk()).andExpect(header().string("Cache-Control", "private, no-store"))
                    .andExpect(jsonPath("$.items[0].symbol").value(session.equals(alice) ? "FIRST" : "SECOND"));
        }
        access.lock(alice);
        http.perform(get(ROOT + "ipo-applications").param("account", "UPSTOX:primary")
                        .header(PortfolioAccess.SESSION_HEADER, alice))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void rejectsCredentialsSharedAcrossOwners() throws Exception {
        env.setProperty("SECOND_UPSTOX", "first-oauth");
        http.perform(get(ROOT + "ipo-applications").param("account", "UPSTOX:primary")
                        .header(PortfolioAccess.SESSION_HEADER, access.unlock("1234").token()))
                .andExpect(status().isForbidden());
        verifyNoInteractions(ipos);
    }

    private static UpstoxIpos.Page<UpstoxIpos.Application> page(String symbol) {
        return new UpstoxIpos.Page<>(List.of(new UpstoxIpos.Application("order", "ipo", symbol, "regular", null,
                UpstoxIpos.ApplicationStatus.ALLOTTED, UpstoxIpos.MandateStatus.APPROVED, List.of(100L), 50L)), 1, 1, 1, false);
    }
}
