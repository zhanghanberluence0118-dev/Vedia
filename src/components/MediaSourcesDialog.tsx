import { X } from "lucide-react";
import { LOCAL_PROVIDER_ID, RESERVED_PROVIDER_NOTE, listMediaProviders } from "../lib/mediaProvider";
import { Modal } from "./Modal";
import "../styles/production.css";

export default function MediaSourcesDialog({ close }: { close: () => void }) {
  const providers = listMediaProviders();
  return (
    <Modal label="素材来源" close={close} className="production-sheet">
      <header className="production-head">
        <div>
          <h2>素材来源</h2>
          <p>{RESERVED_PROVIDER_NOTE}。本地导入入口保持不变，也不会保存或请求任何密钥。</p>
        </div>
        <button className="vd-icon" aria-label="关闭素材来源" onClick={close}>
          <X size={16} />
        </button>
      </header>
      <ul className="provider-list">
        {providers.map((provider) => (
          <li key={provider.id} data-enabled={provider.enabled || undefined}>
            <div>
              <strong>{provider.name}</strong>
              <p>{provider.describe()}</p>
            </div>
            <span>{provider.id === LOCAL_PROVIDER_ID ? "当前使用" : "未启用"}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
