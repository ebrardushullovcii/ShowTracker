import { SheetHeader } from "@/components/SheetHeader";
import { Sheet, SheetDragHandle } from "@/components/Sheet";
import { useSheetMetrics } from "@/components/sheetLayout";
import { View } from "react-native";
import { BrandLoader } from "@/components/BrandLoader";
import ShareComposer from "./ShareComposer";
import type { ShareCollection } from "@/lib/sharing/types";

type ShareModalProps = {
  collection: ShareCollection | null;
  onClose: () => void;
  onDismiss?: () => void;
  loading?: boolean;
};

export function ShareModal({ collection, onClose, onDismiss, loading }: ShareModalProps) {
  const single = collection?.context === "Single show";
  const { isDesktop, height } = useSheetMetrics();
  const compact = isDesktop && (single || loading);
  return (
    <Sheet
      visible={!!collection || !!loading}
      onClose={onClose}
      onDismiss={onDismiss}
      label="Share shows"
      size={compact ? "auto" : "tall"}
      maxWidth={compact ? 940 : 1180}
      contentDraggable={false}
      surface="base"
    >
      <SheetDragHandle>
        <SheetHeader
          title={single || loading ? "Share" : "Share shows"}
          detail={single ? collection.title : collection?.context}
          detailPlacement="stacked"
          onClose={onClose}
          closeLabel="Close share preview"
        />
      </SheetDragHandle>
      <View
        className={compact ? "min-h-0 shrink" : "min-h-0 flex-1"}
        style={compact ? { height: Math.min(420, height * 0.65) } : undefined}
      >
        {loading ? <View className="flex-1 items-center justify-center"><BrandLoader /></View> : null}
        {collection ? <ShareComposer collection={collection} onClose={onClose} /> : null}
      </View>
    </Sheet>
  );
}
