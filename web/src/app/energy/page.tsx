import { loadOpsdReport } from "@/lib/data";
import { EnergyWorkspace } from "@/components/EnergyWorkspace";

export default function EnergyPage() {
  const report = loadOpsdReport();
  return <EnergyWorkspace report={report} />;
}
