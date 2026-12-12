import { Field, FieldGroup } from "@/components/Field";
import { useRef } from "react";
import { Link } from "expo-router";
import {
  Platform,
  Pressable,
  Text,
  type TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { BrandLoader } from "@/components/BrandLoader";
import { AuthFormCard } from "@/components/auth/AuthFormCard";
import { AuthTicket } from "@/components/auth/AuthTicket";
import { useSignInForm } from "@/components/auth/useAuthForms";

export function LoginScreen() {
  const passwordInput = useRef<TextInput>(null);
  const {
    email,
    setEmail,
    password,
    setPassword,
    showPassword,
    setShowPassword,
    error,
    success,
    isPending,
    handleSignIn,
    handleAnonymousSignIn,
    guestAllowed,
  } = useSignInForm();

  return (
    <AuthFormCard>
      <Text className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
        Sign in
      </Text>
      <Text
        className="mt-1 text-3xl text-text-primary"
        style={{ fontFamily: "Courier New", fontWeight: "900" }}
      >
        Welcome back
      </Text>
      <Text className="mt-1 text-sm text-text-secondary">
        Continue your watch journey.
      </Text>

      <View className="mt-5">
        <FieldGroup>
          <Field
            label="Email" value={email} onChangeText={setEmail} editable={!isPending}
            keyboardType="email-address" autoComplete="email" autoCorrect={false} autoCapitalize="none"
            returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordInput.current?.focus()}
          />
          <Field
            divider ref={passwordInput} label="Password" value={password}
            onChangeText={setPassword} editable={!isPending} autoCapitalize="none" autoCorrect={false}
            secureTextEntry={!showPassword} onReveal={() => setShowPassword(prev => !prev)}
            autoComplete="current-password" returnKeyType="go" onSubmitEditing={handleSignIn}
          />
        </FieldGroup>
      </View>

      {error ? (
        <View className="mt-3 flex-row items-start gap-2 rounded-xl border border-primary/30 bg-primary/10 px-3 py-2.5">
          <Ionicons name="alert-circle-outline" size={16} color="#ef4444" />
          <Text className="flex-1 text-sm text-primary">{error}</Text>
        </View>
      ) : null}

      {success ? (
        <View className="mt-3 flex-row items-start gap-2 rounded-xl border border-success/30 bg-success/10 px-3 py-2.5">
          <Ionicons name="checkmark-circle-outline" size={16} color="#34d399" />
          <Text className="flex-1 text-sm text-success">{success}</Text>
        </View>
      ) : null}

      <Pressable
        onPress={handleSignIn}
        disabled={isPending}
        className="mt-4 min-h-12 items-center justify-center rounded-full bg-primary py-3 active:opacity-90"
      >
        {isPending ? (
          <BrandLoader compact onPrimary />
        ) : (
          <Text className="text-sm font-black uppercase tracking-wide text-white">Sign In</Text>
        )}
      </Pressable>

      {guestAllowed && (
        <Pressable
          onPress={handleAnonymousSignIn}
          disabled={isPending}
          className="mt-2 flex-row items-center justify-center gap-2 min-h-12 rounded-full border border-border-bright bg-bg-elevated/70 py-3 active:opacity-90"
        >
          <Ionicons name="person-outline" size={15} color="#a1a1aa" />
          <Text className="text-sm font-semibold text-text-primary">Continue as guest</Text>
        </Pressable>
      )}

      <View className="mt-4 flex-row items-center justify-center gap-1">
        <Text className="text-sm text-text-secondary">Need an account?</Text>
        <Link href="/register" asChild>
          <Pressable className="min-h-11 justify-center">
            <Text className="text-sm font-bold text-primary">Create one</Text>
          </Pressable>
        </Link>
      </View>
    </AuthFormCard>
  );
}

export default function LoginRoute() {
  // Web uses the ticket page that matches the landing; native keeps this screen.
  return Platform.OS === "web" ? <AuthTicket mode="signIn" /> : <LoginScreen />;
}
