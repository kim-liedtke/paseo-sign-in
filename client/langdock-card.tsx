import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useQueryClient } from "@tanstack/react-query";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  langdockCheckRpc,
  langdockErrorText,
  langdockSaveRpc,
  langdockStateRpc,
  type LangdockStatus,
} from "../shared/langdock";
import { Button, Callout, Field, toneColor } from "./parts";
import { useLangdockSetup } from "./use-langdock-setup";

const NOT_USED_YET = "The key is stored, but Paseo does not use it yet. Save again, or ask your admin.";
const SAVED_TEXT = {
  loaded: "Langdock is set up. Start a new agent to use it.",
  written: "The key is stored. Paseo uses it after its next start. Ask your admin to restart it.",
  skipped: NOT_USED_YET,
  failed: NOT_USED_YET,
} as const;

function stateLine(state: LangdockStatus["state"]) {
  if (state === "ready") return { text: "Set up", tone: "success" } as const;
  if (state === "no_key") return { text: "Not set up", tone: "danger" } as const;
  return { text: "Status not available", tone: "neutral" } as const;
}

/** A list of choices with one chosen row. */
function Choices(props: {
  theme: PluginTheme;
  label: string;
  options: readonly { value: string; label: string }[];
  chosen: string | null;
  row?: boolean;
  onChoose(value: string): void;
}) {
  const { theme, label, options, chosen, row, onChoose } = props;
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <View accessibilityRole="radiogroup" style={{ flexDirection: row ? "row" : "column", gap: 6 }}>
        {options.map((option) => {
          const selected = option.value === chosen;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityLabel={`${label}: ${option.label}`}
              accessibilityState={{ checked: selected }}
              onPress={() => onChoose(option.value)}
              style={{
                paddingVertical: 10,
                paddingHorizontal: 12,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: selected ? theme.colors.accent : theme.colors.border,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: selected ? "600" : "400" }}>
                {selected ? `✓ ${option.label}` : option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const REGIONS = [
  { value: "eu", label: "EU" },
  { value: "us", label: "US" },
] as const;

export function LangdockCard(props: { theme: PluginTheme; compact: boolean; status: LangdockStatus }) {
  const { theme, compact, status } = props;
  const queryClient = useQueryClient();
  const check = useRpc(langdockCheckRpc);
  const save = useRpc(langdockSaveRpc);
  const readState = useRpc(langdockStateRpc);
  const setup = useLangdockSetup({
    queryClient,
    startOpen: status.state === "no_key",
    current: status,
    check: (credential) => check({ credential }),
    save: (credential, model, smallModel) => save({ credential, model, smallModel }),
    readState: () => readState({}),
  });

  const line = stateLine(status.state);
  const ready = status.state === "ready";
  const buttons = { flexDirection: compact ? "column" : "row", gap: 8 } as const;
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 18 } as const;
  const body = { color: theme.colors.foreground, fontSize: 14, lineHeight: 20 } as const;
  const models = setup.models.map((id) => ({ value: id, label: id }));

  return (
    <View
      style={{
        gap: 16,
        padding: compact ? 14 : 20,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 17, fontWeight: "600" }}>Langdock</Text>
        <Text style={{ color: toneColor(theme, line.tone), fontSize: 13, fontWeight: "600" }}>{line.text}</Text>
      </View>

      {setup.message ? (
        <Callout theme={theme} tone="danger">
          {setup.message}
        </Callout>
      ) : null}
      {setup.step === "saved" && setup.paseo ? (
        <Callout theme={theme} tone={setup.paseo === "loaded" ? "success" : "warning"}>
          {SAVED_TEXT[setup.paseo]}
        </Callout>
      ) : null}
      {status.state === "unavailable" ? (
        <Callout theme={theme} tone="warning">
          {langdockErrorText.bad_output}
        </Callout>
      ) : null}

      {ready ? (
        <View style={{ gap: 12 }}>
          <Field theme={theme} label="Main model" value={status.model ?? "Not reported"} />
          <Field theme={theme} label="Small model" value={status.smallModel ?? "Not reported"} />
        </View>
      ) : null}

      {setup.step === "key" ? (
        <View style={{ gap: 12 }}>
          <Text style={body}>Paste your Langdock API key.</Text>
          <TextInput
            accessibilityLabel="Langdock API key"
            value={setup.key}
            onChangeText={setup.setKey}
            placeholder="API key"
            placeholderTextColor={theme.colors.foregroundMuted}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            onSubmitEditing={setup.submitKey}
            style={{
              color: theme.colors.foreground,
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 8,
              paddingVertical: 10,
              paddingHorizontal: 12,
              fontSize: 14,
            }}
          />
          <Text style={muted}>In Langdock: Settings → Account → API keys</Text>
          <Choices
            theme={theme}
            label="Region of your Langdock workspace"
            options={REGIONS}
            chosen={setup.region}
            row
            onChoose={(value) => setup.setRegion(value === "us" ? "us" : "eu")}
          />
          <View style={buttons}>
            <Button
              theme={theme}
              primary
              label="Check key"
              disabled={setup.key.trim() === ""}
              onPress={setup.submitKey}
            />
            {ready ? <Button theme={theme} label="Cancel" onPress={setup.close} /> : null}
          </View>
        </View>
      ) : null}

      {setup.step === "checking" ? <Text style={muted}>Checking the key with Langdock…</Text> : null}

      {setup.step === "models" ? (
        <View style={{ gap: 12 }}>
          <Text style={body}>Choose the Claude models of your workspace.</Text>
          <Choices
            theme={theme}
            label="Main model"
            options={models}
            chosen={setup.model}
            onChoose={setup.setModel}
          />
          <Choices
            theme={theme}
            label="Small model, for background tasks"
            options={models}
            chosen={setup.smallModel}
            onChoose={setup.setSmallModel}
          />
          <View style={buttons}>
            <Button theme={theme} primary label="Save" onPress={setup.submitModels} />
            <Button theme={theme} label={ready ? "Cancel" : "Use another key"} onPress={setup.close} />
          </View>
        </View>
      ) : null}

      {setup.step === "saving" ? (
        <Text style={muted}>Testing the models and saving. This can take a few minutes.</Text>
      ) : null}

      {ready && (setup.step === "closed" || setup.step === "saved") ? (
        <View style={{ gap: 12 }}>
          <View style={buttons}>
            {status.publicAddress ? (
              <Button theme={theme} label="Replace key" onPress={setup.replaceKey} />
            ) : null}
            <Button theme={theme} label="Change models" onPress={setup.changeModels} />
          </View>
          {status.publicAddress ? null : (
            <Text style={muted}>
              This account uses its own Langdock server. Ask your admin to replace the key.
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}
