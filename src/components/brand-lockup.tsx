export function BrandLockup({ size = "header" }: { size?: "header" | "login" }) {
  const login = size === "login";
  return (
    <div className={login ? "flex flex-col items-start gap-2" : "flex items-baseline gap-2.5"}>
      <span
        className={login ? "text-[30px] leading-none font-semibold tracking-[-0.02em] text-white" : "text-[24px] leading-none font-semibold tracking-[-0.02em] text-white"}
        style={{ fontFamily: "var(--font-genesis), sans-serif" }}
      >
        Genesis
      </span>
      <span className="inline-flex items-center gap-1.5 text-[13px] leading-none text-[#6b7fa8]">
        <span>by</span>
        <img src="/photokeyworder-logo.png" alt="PhotoKeyworder" className="h-[18px] w-auto" />
      </span>
    </div>
  );
}
