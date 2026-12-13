/** Shared by the main and pet windows. */
export const PET_LOCK_KEY = "flat2rig.petLocked";

export const PET_SIZES = [
  { id: "s", label: "작게", width: 300, height: 390 },
  { id: "m", label: "보통", width: 420, height: 540 },
  { id: "l", label: "크게", width: 600, height: 780 },
] as const;
