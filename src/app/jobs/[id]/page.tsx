import { JobView } from "@/components/job-view";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <JobView id={id} />;
}
