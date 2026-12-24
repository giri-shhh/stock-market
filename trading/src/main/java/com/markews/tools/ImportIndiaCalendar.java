package com.markews.tools;

import com.markews.data_ingestion.marketevents.IndiaCalendarImport;
import com.markews.data_ingestion.marketevents.MarketEventRepository;
import java.io.IOException;
import java.nio.file.Path;
import org.slf4j.LoggerFactory;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;

public class ImportIndiaCalendar {
    public static void main(String[] args) throws IOException {
        if (args.length != 1) throw new IllegalArgumentException("Supply one reviewed market calendar CSV path");
        try (var context = new SpringApplicationBuilder(ImportConfig.class).web(WebApplicationType.NONE).run()) {
            int count = IndiaCalendarImport.importFile(Path.of(args[0]), context.getBean(MarketEventRepository.class));
            LoggerFactory.getLogger(ImportIndiaCalendar.class).info("Market calendar import applied {} events", count);
        }
    }

    @Configuration(proxyBeanMethods = false)
    @EnableAutoConfiguration
    @Import(MarketEventRepository.class)
    static class ImportConfig {}
}
