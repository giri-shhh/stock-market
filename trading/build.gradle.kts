plugins {
	java
	id("org.springframework.boot") version "4.1.2"
	id("io.spring.dependency-management") version "1.1.7"
	id("com.google.protobuf") version "0.9.5"
}

group = "com.markews"
version = "0.0.1-SNAPSHOT"

java {
	toolchain {
		languageVersion = JavaLanguageVersion.of(21)
	}
}

repositories {
	mavenCentral()
}

dependencies {
	implementation("org.apache.pdfbox:pdfbox:3.0.8")
	implementation("org.apache.httpcomponents.client5:httpclient5")
	implementation("org.apache.httpcomponents.core5:httpcore5-reactive")
	testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
	implementation("org.springframework.boot:spring-boot-starter-data-mongodb-reactive")
	implementation("org.springframework:spring-webflux")
	implementation("org.springframework.boot:spring-boot-starter-actuator")
	implementation("io.micrometer:micrometer-registry-prometheus")
	implementation("io.micrometer:micrometer-observation")
	implementation("io.micrometer:micrometer-java21")
	implementation("org.springframework.boot:spring-boot-micrometer-tracing-opentelemetry")
	implementation("io.micrometer:micrometer-tracing-bridge-otel")
	implementation("io.micrometer:context-propagation")
	implementation("io.opentelemetry:opentelemetry-exporter-otlp") {
		// Keep the Socket.IO / MockWebServer OkHttp version intact.
		exclude(group = "io.opentelemetry", module = "opentelemetry-exporter-sender-okhttp")
	}
	runtimeOnly("io.opentelemetry:opentelemetry-exporter-sender-jdk")
	implementation("org.springframework.boot:spring-boot-starter-data-mongodb")
	implementation("org.springframework.boot:spring-boot-starter-mongodb")
	implementation("org.springframework.boot:spring-boot-starter-restclient")
	implementation("org.springframework.boot:spring-boot-starter-validation")
	implementation("org.springframework.boot:spring-boot-starter-webmvc")
	implementation("org.springframework.ai:spring-ai-openai:2.0.3")
	implementation("io.socket:socket.io-client:2.1.2")
	implementation("com.google.protobuf:protobuf-java:4.33.2")
	implementation("org.springdoc:springdoc-openapi-starter-webmvc-ui:3.2.0")
	compileOnly("org.projectlombok:lombok")
	developmentOnly("org.springframework.boot:spring-boot-devtools")
	annotationProcessor("org.projectlombok:lombok")
	testImplementation("org.springframework.boot:spring-boot-starter-actuator-test")
	testImplementation("org.springframework.boot:spring-boot-starter-data-mongodb-test")
	testImplementation("org.springframework.boot:spring-boot-starter-mongodb-test")
	testImplementation("org.springframework.boot:spring-boot-starter-restclient-test")
	testImplementation("org.springframework.boot:spring-boot-starter-webmvc-test")
	testCompileOnly("org.projectlombok:lombok")
	testRuntimeOnly("org.junit.platform:junit-platform-launcher")
	testAnnotationProcessor("org.projectlombok:lombok")
}

tasks.withType<Test> {
	useJUnitPlatform()
}

tasks.processResources {
	val release = project.version.toString()
	inputs.property("release", release)
	filesMatching("application-observability.yaml") {
		filter { it.replace("@projectVersion@", release) }
	}
}

protobuf {
	protoc {
		artifact = "com.google.protobuf:protoc:4.33.2"
	}
}

tasks.register<JavaExec>("importIndiaCalendar") {
	group = "application"
	description = "Imports a reviewed market calendar CSV into MongoDB."
	classpath = sourceSets.main.get().runtimeClasspath
	mainClass = "com.markews.tools.ImportIndiaCalendar"
	javaLauncher = javaToolchains.launcherFor(java.toolchain)
	systemProperty("spring.devtools.restart.enabled", "false")
}
