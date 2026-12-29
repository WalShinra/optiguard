import { loadCvrpReport, loadOpsdReport } from "@/lib/data";
import { DriftWorkspace } from "@/components/DriftWorkspace";

export default function DriftPage() {
  const opsdReport = loadOpsdReport();
  const cvrpReport = loadCvrpReport();
  return <DriftWorkspace opsdReport={opsdReport} cvrpReport={cvrpReport} />;
}
