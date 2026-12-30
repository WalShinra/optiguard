import { loadCvrpReport, loadMultiseedStats } from "@/lib/data";
import { LogisticsWorkspace } from "@/components/LogisticsWorkspace";

export default function LogisticsPage() {
  const report = loadCvrpReport();
  const multiseedStats = loadMultiseedStats();
  return <LogisticsWorkspace report={report} multiseedStats={multiseedStats} />;
}
