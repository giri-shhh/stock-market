package com.markews.data_ingestion.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.test.context.ConfigDataApplicationContextInitializer;
import org.springframework.context.support.GenericApplicationContext;
import org.springframework.mock.env.MockEnvironment;

class ApplicationYamlTest {
    private static final Map<String, String> PROVIDER_SETTINGS = Map.of(
            "twelve-data.api-key", "TWELVE_DATA_API_KEY",
            "marketaux.api-token", "MARKETAUX_API_TOKEN",
            "newsdata.api-key", "NEWSDATA_API_KEY",
            "whatsapp.api.access-token", "WHATSAPP_ACCESS_TOKEN",
            "whatsapp.api.app-secret", "WHATSAPP_APP_SECRET",
            "whatsapp.api.phone-number-id", "WHATSAPP_PHONE_NUMBER_ID",
            "whatsapp.api.business-account-id", "WHATSAPP_BUSINESS_ACCOUNT_ID",
            "fred.api-key", "FRED_API_KEY",
            "upstox.analytics-token", "UPSTOX_ANALYTICS_TOKEN");

    @Test
    void providerCredentialsAndPortfolioPinsHaveNoBuiltInValues() {
        var environment = load(new MockEnvironment(), "portfolio-indmoney");

        PROVIDER_SETTINGS.keySet().forEach(property ->
                assertThat(environment.getRequiredProperty(property)).as(property).isEmpty());
        assertThat(environment.getRequiredProperty("fred.enabled", Boolean.class)).isFalse();
        assertThat(environment.getRequiredProperty("portfolio.demo.pin")).isEmpty();
        assertThat(environment.getProperty("GROWW_ACCESS_TOKEN")).isNull();
        assertThat(environment.getProperty("INDSTOCKS_TOKEN")).isNull();
        assertThat(environment.getProperty("PORTFOLIO_ACCESS_PIN")).isNull();
    }

    @Test
    void providerCredentialsResolveFromExternalSettings() {
        var environment = new MockEnvironment().withProperty("FRED_ENABLED", "true");
        PROVIDER_SETTINGS.values().forEach(variable -> environment.setProperty(variable, "test-" + variable));
        load(environment);

        PROVIDER_SETTINGS.forEach((property, variable) ->
                assertThat(environment.getRequiredProperty(property)).as(property).isEqualTo("test-" + variable));
        assertThat(environment.getRequiredProperty("fred.enabled", Boolean.class)).isTrue();
    }

    @Test
    void devInheritsLocalMongoDefaults(@TempDir Path home) {
        var environment = load(new MockEnvironment().withProperty("user.home", home.toString()), "dev");

        assertThat(environment.getRequiredProperty("spring.mongodb.uri"))
                .isEqualTo("mongodb://localhost:27017/cryptomarket");
        assertThat(environment.getRequiredProperty("spring.data.mongodb.auto-index-creation", Boolean.class)).isFalse();
    }

    @Test
    void devLoadsUpstoxTokenFromPrivateSettings(@TempDir Path home) throws Exception {
        var directory = Files.createDirectories(home.resolve(".market-pulse"));
        Files.writeString(directory.resolve("indmoney.properties"), "UPSTOX_ANALYTICS_TOKEN=fixture-upstox-token\n");

        var environment = load(new MockEnvironment().withProperty("user.home", home.toString()), "dev");

        assertThat(environment.getRequiredProperty("upstox.analytics-token")).isEqualTo("fixture-upstox-token");
    }

    @Test
    void prodRequiresAnExternalMongoUri() {
        var environment = load(new MockEnvironment(), "prod");

        assertThatIllegalArgumentException().isThrownBy(() -> environment.getRequiredProperty("spring.mongodb.uri"))
                .withMessageContaining("MONGODB_URI");
        environment.setProperty("MONGODB_URI", "mongodb://db.example.test/cryptomarket");
        assertThat(environment.getRequiredProperty("spring.mongodb.uri"))
                .isEqualTo("mongodb://db.example.test/cryptomarket");
        assertThat(environment.getRequiredProperty("spring.data.mongodb.auto-index-creation", Boolean.class)).isFalse();
    }

    private static MockEnvironment load(MockEnvironment environment, String... profiles) {
        environment.setProperty("spring.config.location", "classpath:/");
        environment.setActiveProfiles(profiles);
        try (var context = new GenericApplicationContext()) {
            context.setEnvironment(environment);
            new ConfigDataApplicationContextInitializer().initialize(context);
            return environment;
        }
    }
}
