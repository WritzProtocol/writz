/** The Protocol page: live reads in blocks and the contract list. */

export const grid =
  "grid grid-cols-[minmax(0,7fr)_minmax(0,5fr)] gap-12 mt-12 [align-items:start] max-xl:grid-cols-[minmax(0,1fr)] max-xl:mt-10 max-md:mt-8";
export const block = "flex flex-col gap-1 min-w-0";
export const wide = "mt-16 max-md:mt-12";
export const blockHead = "flex justify-between items-baseline flex-wrap gap-y-1 gap-x-4 mb-4";
export const h2 = "text-[length:clamp(21px,1.8vw,25px)] font-semibold tracking-[-0.014em] leading-[1.25]";
export const at = "font-[family-name:var(--ff-mono),ui-monospace,monospace] text-[13px] text-muted";
export const text = "text-[17px] leading-[1.3]";
/** A hint placed straight in a block. */
export const blockHint = "mt-3";

export const contracts =
  "grid grid-cols-[repeat(auto-fit,minmax(min(100%,420px),1fr))] gap-1 m-0 [&>div]:flex [&>div]:justify-between [&>div]:items-center [&>div]:flex-wrap [&>div]:gap-y-1 [&>div]:gap-x-4 [&>div]:min-h-14 [&>div]:py-1.5 [&>div]:px-5 max-md:[&>div]:px-4 [&>div]:bg-[color-mix(in_oklab,var(--heading)_6%,var(--bg))] [&>div]:text-[15px] [&_dt]:text-body [&_dd]:m-0 [--link-display:inline-flex] [--link-align:center] [--link-min-h:44px] [&_a]:text-[14px]";
