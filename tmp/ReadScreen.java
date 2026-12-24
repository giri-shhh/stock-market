package com.markews.data_ingestion.upstox;
import com.mongodb.client.MongoClients;
import org.springframework.data.mongodb.core.MongoTemplate;
public class ReadScreen {
 public static void main(String[] args){
 try(var client=MongoClients.create("mongodb://127.0.0.1:27017")) {
 var db=new MongoTemplate(client,"cryptomarket");
 var name="stock_screener_snapshots";
 System.out.println("snapshots "+db.getCollection(name).countDocuments());
 var list=db.findAll(ScreenSnapshots.Enrichment.class,name);
 System.out.println("mapped "+list.size());
 var counts = new java.util.TreeMap<String, Integer>();
 for(var item : list) item.fundamentals().keySet().forEach(k -> counts.merge(k,1,Integer::sum));
 System.out.println("counts "+counts);
 }
 }
}
