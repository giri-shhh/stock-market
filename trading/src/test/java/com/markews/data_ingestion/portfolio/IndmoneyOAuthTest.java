package com.markews.data_ingestion.portfolio;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

class IndmoneyOAuthTest {
    @Test
    void startsOnlyForTheOwnersIndmoneyAccountAndUsesRestrictedScopeAndPkce() throws Exception {
        var mongo = mock(MongoTemplate.class);
        String callback = "http://localhost:5195" + IndmoneyOAuth.CALLBACK;
        var oauth = new IndmoneyOAuth(mongo, JsonMapper.builder().build(), "client-id", "secret",
                Base64.getUrlEncoder().encodeToString(new byte[32]), callback);
        try {
            var owner = new PortfolioAccess.Owner("owner", false, List.of(
                    new PortfolioAccess.Connection(PortfolioData.Broker.INDMONEY, "primary", null, null, null)));
            var other = new PortfolioAccess.Owner("other", false, List.of());
            assertThatThrownBy(() -> oauth.start(other, "INDMONEY:primary"))
                    .isInstanceOf(ResponseStatusException.class);
            var url = URI.create(oauth.start(owner, "INDMONEY:primary").url());
            assertThat(url.getHost()).isEqualTo("mcp.indmoney.com");
            var params = new HashMap<String, String>();
            for (String parameter : url.getRawQuery().split("&")) {
                var parts = parameter.split("=", 2);
                params.put(parts[0], URLDecoder.decode(parts[1], StandardCharsets.UTF_8));
            }
            assertThat(params).containsEntry("scope", "portfolio:read")
                    .containsEntry("redirect_uri", callback).containsEntry("code_challenge_method", "S256")
                    .doesNotContainKey("client_secret");
            assertThat(params.get("code_challenge")).matches("[A-Za-z0-9_-]{43}");
            assertThat(oauth.complete(params.get("state"), null)).isFalse();
            assertThat(oauth.complete(params.get("state"), "replayed-code")).isFalse();
            verifyNoInteractions(mongo);
        } finally {
            oauth.close();
        }
    }
}
