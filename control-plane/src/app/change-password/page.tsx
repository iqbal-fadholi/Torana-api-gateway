import { redirect } from "next/navigation";
import ChangePasswordForm from "@/components/ChangePasswordForm";
import { getServerAuthState } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Update Password — Custom API Gateway Control Plane",
};

export default async function ChangePasswordPage() {
  const auth = await getServerAuthState();
  if (auth.kind === "setup_required") {
    redirect("/setup");
  }
  if (auth.kind === "unauthenticated") {
    redirect("/login");
  }

  return (
    <ChangePasswordForm user={auth.user} forced={auth.mustChangePassword} />
  );
}
