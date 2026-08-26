/** qrcode-terminal 是可选 CLI 依赖（无类型声明），最小化声明供 typecheck */
declare module "qrcode-terminal" {
  interface QrOptions {
    small?: boolean;
  }
  interface QrTerminal {
    generate(content: string, options?: QrOptions): void;
    generate(content: string, callback?: (qr: string) => void): void;
  }
  const qr: QrTerminal;
  export default qr;
}