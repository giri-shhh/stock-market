package com.markews.data_ingestion.ipo;

import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;

@Retention(RetentionPolicy.RUNTIME)
@ConditionalOnProperty(prefix = "market-pulse.ipo.documents", name = "enabled", havingValue = "true")
@interface DocumentsEnabled {}
