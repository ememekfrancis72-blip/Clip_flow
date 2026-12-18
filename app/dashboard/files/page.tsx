import { getCurrentUser } from "@/lib/auth";
import { FileManager } from "@/components/file-manager";

export const dynamic = "force-dynamic";

export default async function FilesPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  return <FileManager />;
}
