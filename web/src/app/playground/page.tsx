import type { Metadata } from "next";
import { loadPlaygroundPresets } from "@/lib/data";
import { PlaygroundWorkspace } from "@/components/PlaygroundWorkspace";

export const metadata: Metadata = {
  title: "Data Gate Playground | OptiGuard",
  description:
    "Client-side pre-solve data validation sandbox for OPSD energy JSON and CVRPLIB .vrp files with live fault injection.",
};

export default function PlaygroundPage() {
  const presets = loadPlaygroundPresets();
  return <PlaygroundWorkspace presets={presets} />;
}
