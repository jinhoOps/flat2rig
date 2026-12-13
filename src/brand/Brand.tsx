import "./brand.css";

export function BrandWordmark() {
  return (
    <span className="brand-wordmark">
      flat<span className="brand-two">2</span>rig
    </span>
  );
}

/** The app icon face; the full figure of public/logo.svg is not legible at header size. */
export function BrandMark() {
  return (
    <span className="brand-mark">
      <img src={`${import.meta.env.BASE_URL}brand/logo-icon.svg`} alt="" draggable={false} />
    </span>
  );
}
