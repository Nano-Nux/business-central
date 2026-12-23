import type { ImgHTMLAttributes } from "react";

export default function Image({
  unoptimized: _unoptimized,
  priority: _priority,
  fill,
  ...props
}: ImgHTMLAttributes<HTMLImageElement> & {
  unoptimized?: boolean;
  priority?: boolean;
  fill?: boolean;
}) {
  void _unoptimized;
  void _priority;
  // All embedded assets are served directly; there is no Next image server.
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      {...props}
      alt={props.alt ?? ""}
      style={
        fill
          ? { ...props.style, position: "absolute", inset: 0, width: "100%", height: "100%" }
          : props.style
      }
    />
  );
}
