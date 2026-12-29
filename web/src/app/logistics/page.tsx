import { loadCvrpReport } from "@/lib/data";
import { LogisticsWorkspace } from "@/components/LogisticsWorkspace";

export default function LogisticsPage() {
  const report = loadCvrpReport();
  return <LogisticsWorkspace report={report} />;
}
