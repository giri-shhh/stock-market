package com.markews.data_ingestion.ipo;

import java.io.IOException;
import java.nio.file.Path;
import org.springframework.core.io.Resource;

interface IpoDocumentStorage {
    Path temporaryFile() throws IOException;
    String key(String ipoId, IpoDocument.Type type, int version);
    void store(String key, Path temporaryFile) throws IOException;
    Resource retrieve(String key) throws IOException;
    boolean exists(String key);
    long getFileSize(String key) throws IOException;
    void cleanup() throws IOException;
}
