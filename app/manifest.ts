import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "ClipFlow — AI video repurposing",
    short_name: "ClipFlow",
    description:
      "Turn long videos into moments worth sharing. AI clipping, captions and Smart Reframe.",
    start_url: "/",
    display: "standalone",
    background_color: "#090811",
    theme_color: "#090811",
    icons: [
      {
        src: "/brand/favicon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/brand/logo-mark.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "maskable",
      },
    ],
  };
}
