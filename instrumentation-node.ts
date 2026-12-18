import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getDb } from "./lib/db";

// The OpenTelemetry exporters read OTEL_EXPORTER_OTLP_* when they start. When
// those are not set and a Superlog ingest key is present, derive them from it.
if (!process.env.OTEL_EXPORTER_OTLP_HEADERS) {
  const ingestKey = process.env.SUPERLOG_INGEST_KEY;
  if (ingestKey?.startsWith("sl_ingest_")) {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT ||= "https://superlog.sh/api/ingest";
    process.env.OTEL_EXPORTER_OTLP_HEADERS ||= `x-api-key=${ingestKey}`;
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL ||= "http/protobuf";
  }
}

if (process.env.OTEL_EXPORTER_OTLP_HEADERS) {
  const sdk = new NodeSDK({
    serviceName: "clipflow",
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [
      getNodeAutoInstrumentations({
        "@opentelemetry/instrumentation-fs": { enabled: false },
      }),
    ],
  });
  sdk.start();

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => void sdk.shutdown().finally(() => process.exit(0)));
  }
}

// Opening the database runs the full schema + admin table initialisation.
getDb();
