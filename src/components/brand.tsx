import { useId } from "react";
import { cn } from "@/lib/utils";

/*
 * The PortBee logo, from the designer's files in public/brand/. Drawn inline (not as <img>) so
 * the "Port" letters take the colour of the text around them and stay readable in every look;
 * the bee and the honey block keep their own colours.
 */

const ICON =
  '<path d="M106 114 C 102 160, 60 140, 46 168" fill="none" stroke="#17191E" stroke-width="5" stroke-linecap="round"/>\n<g transform="rotate(22 42 180)">\n<rect x="32" y="168" width="20" height="24" rx="3" fill="#F5B82E" stroke="#17191E" stroke-width="3.5"/>\n<g stroke="#17191E" stroke-width="2" stroke-linecap="round"><line x1="36.5" y1="183" x2="36.5" y2="188"/><line x1="40" y1="183" x2="40" y2="188"/><line x1="43.5" y1="183" x2="43.5" y2="188"/><line x1="47" y1="183" x2="47" y2="188"/></g>\n</g>\n<g transform="translate(118 82) rotate(20) scale(0.78) translate(-100 -108)">\n<ellipse cx="70" cy="82" rx="24" ry="13" transform="rotate(-30 70 82)" fill="#FFFFFF" stroke="#17191E" stroke-width="4.5"/>\n<ellipse cx="130" cy="82" rx="24" ry="13" transform="rotate(30 130 82)" fill="#FFFFFF" stroke="#17191E" stroke-width="4.5"/>\n<path d="M68 90 L132 90 L132 142 L116 142 L116 154 L84 154 L84 142 L68 142 Z" fill="#F5B82E" stroke="#17191E" stroke-width="5" stroke-linejoin="round"/>\n<g stroke="#17191E" stroke-width="3.2" stroke-linecap="round"><line x1="77" y1="98" x2="77" y2="112"/><line x1="83.6" y1="98" x2="83.6" y2="112"/><line x1="90.2" y1="98" x2="90.2" y2="112"/><line x1="96.8" y1="98" x2="96.8" y2="112"/><line x1="103.4" y1="98" x2="103.4" y2="112"/><line x1="110" y1="98" x2="110" y2="112"/><line x1="116.6" y1="98" x2="116.6" y2="112"/><line x1="123.2" y1="98" x2="123.2" y2="112"/></g>\n<rect x="68" y="120" width="64" height="8" fill="#17191E"/>\n<rect x="73" y="133" width="10" height="5" rx="1.5" fill="#3FD17A" stroke="#17191E" stroke-width="1.5"/>\n<rect x="117" y="133" width="10" height="5" rx="1.5" fill="#FF8A1F" stroke="#17191E" stroke-width="1.5"/>\n<circle cx="100" cy="76" r="12" fill="#17191E"/>\n<path d="M95 67 Q90 55 83 52" fill="none" stroke="#17191E" stroke-width="3.5" stroke-linecap="round"/>\n<path d="M105 67 Q110 55 117 52" fill="none" stroke="#17191E" stroke-width="3.5" stroke-linecap="round"/>\n<circle cx="83" cy="52" r="4.5" fill="#17191E"/><circle cx="117" cy="52" r="4.5" fill="#17191E"/>\n</g>';
const WORD_BLOCK =
  '<rect x="115.53" y="-51.28" width="113.23" height="67.36" rx="6" fill="#F5B82E"/><path d="M126.10399999999998 0.0V-6.496H131.256V-32.704H126.10399999999998V-39.2H146.26399999999998Q149.84799999999998 -39.2 152.50799999999998 -37.996Q155.168 -36.792 156.652 -34.58Q158.136 -32.368 158.136 -29.288V-28.728Q158.136 -26.04 157.128 -24.332Q156.12 -22.624 154.748 -21.7Q153.37599999999998 -20.776 152.144 -20.384V-19.376Q153.37599999999998 -19.04 154.832 -18.116Q156.28799999999998 -17.192 157.32399999999998 -15.456Q158.35999999999999 -13.72 158.35999999999999 -10.92V-10.36Q158.35999999999999 -7.112 156.84799999999998 -4.788Q155.33599999999998 -2.464 152.676 -1.232Q150.016 0.0 146.488 0.0ZM138.648 -6.72H145.59199999999998Q148.0 -6.72 149.48399999999998 -7.896000000000001Q150.968 -9.072000000000001 150.968 -11.256V-11.816Q150.968 -14.0 149.512 -15.176Q148.05599999999998 -16.352 145.59199999999998 -16.352H138.648ZM138.648 -23.072H145.48Q147.77599999999998 -23.072 149.26 -24.247999999999998Q150.744 -25.424 150.744 -27.496000000000002V-28.056Q150.744 -30.184 149.288 -31.332Q147.832 -32.480000000000004 145.48 -32.480000000000004H138.648Z M163.408 0.0V-39.2H188.608V-32.480000000000004H170.79999999999998V-23.128H187.04V-16.408H170.79999999999998V-6.72H188.944V0.0Z M193.432 0.0V-39.2H218.632V-32.480000000000004H200.82399999999998V-23.128H217.064V-16.408H200.82399999999998V-6.72H218.968V0.0Z" fill="#17191E"/>';
const WORD_PORT =
  '<path d="M4.088 0.0V-39.2H19.656Q23.240000000000002 -39.2 26.068 -37.772000000000006Q28.896 -36.344 30.492 -33.74Q32.088 -31.136 32.088 -27.496000000000002V-26.768Q32.088 -23.128 30.436 -20.496000000000002Q28.784 -17.864 25.984 -16.464Q23.184 -15.064 19.656 -15.064H10.136000000000001V0.0ZM10.136000000000001 -20.552H19.04Q22.232 -20.552 24.136 -22.232Q26.04 -23.912 26.04 -26.824V-27.384Q26.04 -30.352 24.136 -32.032000000000004Q22.232 -33.712 19.04 -33.712H10.136000000000001Z M49.96 0.784Q45.816 0.784 42.596000000000004 -0.924Q39.376000000000005 -2.632 37.528000000000006 -5.824Q35.68 -9.016 35.68 -13.384V-14.224Q35.68 -18.592 37.528000000000006 -21.756Q39.376000000000005 -24.92 42.596000000000004 -26.656Q45.816 -28.392 49.96 -28.392Q54.104 -28.392 57.352000000000004 -26.656Q60.6 -24.92 62.44800000000001 -21.756Q64.296 -18.592 64.296 -14.224V-13.384Q64.296 -9.016 62.44800000000001 -5.824Q60.6 -2.632 57.352000000000004 -0.924Q54.104 0.784 49.96 0.784ZM49.96 -4.368Q53.768 -4.368 56.148 -6.804Q58.528000000000006 -9.24 58.528000000000006 -13.552V-14.056000000000001Q58.528000000000006 -18.368000000000002 56.176 -20.804000000000002Q53.824 -23.240000000000002 49.96 -23.240000000000002Q46.208 -23.240000000000002 43.828 -20.804000000000002Q41.448 -18.368000000000002 41.448 -14.056000000000001V-13.552Q41.448 -9.24 43.828 -6.804Q46.208 -4.368 49.96 -4.368Z M70.464 0.0V-27.608H76.12V-24.36H77.01599999999999Q77.688 -26.096 79.172 -26.908Q80.656 -27.72 82.84 -27.72H86.144V-22.512H82.616Q79.816 -22.512 78.024 -20.972Q76.232 -19.432000000000002 76.232 -16.240000000000002V0.0Z M101.496 0.0Q98.976 0.0 97.49199999999999 -1.512Q96.008 -3.024 96.008 -5.5440000000000005V-22.736H88.392V-27.608H96.008V-36.736000000000004H101.776V-27.608H110.008V-22.736H101.776V-6.5520000000000005Q101.776 -4.872 103.344 -4.872H109.112V0.0Z" fill="currentColor"/>';

/** The bee's own area in the designer's drawing, with room for the sticker edge around it. */
const BEE_BOX = "18 12 168 194";

/**
 * The bee, exactly as designed. A thin cream edge around its silhouette, like a die-cut sticker,
 * keeps its dark outlines readable on dark backgrounds; on light ones the edge blends in.
 * `tile` draws it on the pale honey square used for app icons instead.
 */
export function BrandIcon({ className, tile = false }: { className?: string; tile?: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const edge = `<filter id="bee-edge-${id}" x="-10%" y="-10%" width="120%" height="120%"><feMorphology in="SourceAlpha" operator="dilate" radius="5" result="grown"/><feFlood flood-color="#FBF6EA"/><feComposite in2="grown" operator="in" result="edge"/><feMerge><feMergeNode in="edge"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`;
  const art = tile
    ? `<rect x="-2.59" y="16.61" width="195.48" height="195.48" rx="40" fill="#FFF4D6"/>${ICON}`
    : `<defs>${edge}</defs><g filter="url(#bee-edge-${id})">${ICON}</g>`;
  return (
    <svg
      viewBox={tile ? "-2.59 16.61 195.48 195.48" : BEE_BOX}
      className={cn("shrink-0", className)}
      role="img"
      aria-label="PortBee"
      dangerouslySetInnerHTML={{ __html: art }}
    />
  );
}

/** "PortBEE": "Port" in the current text colour, "BEE" on its honey block. */
export function BrandWordmark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="2 -53 229 71"
      className={cn("shrink-0", className)}
      role="img"
      aria-label="PortBee"
      dangerouslySetInnerHTML={{ __html: WORD_PORT + WORD_BLOCK }}
    />
  );
}
