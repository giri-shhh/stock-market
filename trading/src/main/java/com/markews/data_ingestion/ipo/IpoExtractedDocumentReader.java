package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ExtractionData.*;
import static com.markews.data_ingestion.ipo.ExtractionStore.scope;
import static org.springframework.data.mongodb.core.query.Query.query;
import static org.springframework.http.HttpStatus.*;

import java.util.*;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

/** Pin the published run from the completion record for every downstream read. */
public interface IpoExtractedDocumentReader {
    record Source(String ipoId, String documentId, String runId) {}
    List<Section> sections(Source source, SectionType type, int page, int size);
    Page page(Source source, int number);
    List<Table> tables(Source source, TableType type, String section, int page, int size);
}

@Service
@DocumentsEnabled
class ExtractionReader implements IpoExtractedDocumentReader {
    final ExtractionStore store;
    private final ExtractionProperties config;

    ExtractionReader(ExtractionStore store, ExtractionProperties config) {
        this.store = store;
        this.config = config;
    }

    Run resolve(Source source) { return store.resolve(source.ipoId(), source.documentId(), source.runId()); }

    Query window(Criteria filter, String sort, int page, int size) {
        if (page < 1 || size < 1 || size > config.search().maxPageSize()) throw new ResponseStatusException(BAD_REQUEST);
        return query(filter).with(Sort.by(sort, "_id")).skip((page - 1L) * size).limit(size);
    }

    public List<Section> sections(Source source, SectionType type, int page, int size) {
        var filter = scope(resolve(source));
        if (type != null) filter.and("sectionType").is(type);
        return store.db.find(window(filter, "sequence", page, size), Section.class);
    }

    public Page page(Source source, int number) {
        return required(store.page(resolve(source), number));
    }

    static <T> T required(T item) {
        if (item == null) throw new ResponseStatusException(NOT_FOUND);
        return item;
    }

    public List<Table> tables(Source source, TableType type, String section, int page, int size) {
        var filter = scope(resolve(source));
        if (type != null) filter.and("tableType").is(type);
        if (section != null) filter.and("sectionId").is(section);
        return store.db.find(window(filter, "startPage", page, size), Table.class);
    }

    Section section(Run r, String id) {
        return required(store.db.findOne(query(scope(r).and("_id").is(id)), Section.class));
    }

    static String content(Page page, Section section) {
        var blocks = page.layout().stream().filter(b -> section.contains(page.pageNumber, b.order())).toList();
        return PdfPageReader.text(blocks, page.excluded);
    }

    record Hit(int pageNumber, String sectionId, String section, String snippet) {}
    record Matches(long total, int page, int size, String term, List<Hit> items) {}

    Matches search(Source source, String q, String sectionId, int page, Integer records) {
        int size = records == null ? config.search().defaultPageSize() : records;
        if (q.isBlank() || q.length() > 160 || page < 1 || size < 1 || size > config.search().maxPageSize())
            throw new ResponseStatusException(BAD_REQUEST);
        var r = resolve(source);
        var section = sectionId == null ? null : section(r, sectionId);
        String term = FinancialText.clean(q.replace("\"", ""), true).replaceAll("\\s+", " ").trim();
        if (term.isEmpty()) throw new ResponseStatusException(BAD_REQUEST);
        var filter = scope(r);
        if (section != null) filter.and("pageNumber").gte(section.startPage).lte(section.endPage);
        var request = query(filter).with(Sort.by("pageNumber")).cursorBatchSize(5);
        if (store.textSearchReady() && term.matches("[\\p{L}\\p{N} ]+"))
            request.addCriteria(TextCriteria.forLanguage("none").matchingPhrase(term));
        if (section == null) request.fields().include("pageNumber", "normalizedText", "sectionIds");
        List<Hit> hits = new ArrayList<>();
        long total = 0;
        try (var pages = store.db.stream(request, Page.class)) {
            for (var it = pages.iterator(); it.hasNext();) {
                var p = it.next();
                String text = (section == null ? p.normalizedText : FinancialText.clean(content(p, section), true))
                        .replaceAll("\\s+", " ");
                int at = text.toLowerCase(Locale.ROOT).indexOf(term.toLowerCase(Locale.ROOT));
                if (at < 0 || total++ < (page - 1L) * size || hits.size() >= size) continue;
                Section matched = section;
                if (matched == null && !p.sectionIds.isEmpty()) {
                    var original = store.page(r, p.pageNumber);
                    var candidates = store.db.find(query(scope(r).and("_id").in(p.sectionIds))
                            .with(Sort.by(Sort.Direction.DESC, "level")), Section.class);
                    matched = candidates.stream().filter(s -> FinancialText.clean(content(original, s), true)
                            .replaceAll("\\s+", " ").toLowerCase(Locale.ROOT).contains(term.toLowerCase(Locale.ROOT)))
                            .findFirst().orElse(null);
                }
                hits.add(new Hit(p.pageNumber, matched == null ? null : matched.id, matched == null ? null : matched.title,
                        text.substring(Math.max(0, at - 85), Math.min(text.length(), at + term.length() + 100))));
            }
        }
        return new Matches(total, page, size, term, hits);
    }
}
