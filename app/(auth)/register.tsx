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
import { useRegisterForm } from "@/components/auth/useAuthForms";

export function RegisterScreen() {
  const passwordInput = useRef<TextInput>(null);
  const confirmInput = useRef<TextInput>(null);
  const {
    email,
    setEmail,
    password,
    setPassword,
    confirmPassword,
    setConfirmPassword,
    showPassword,
    setShowPassword,
    showConfirmPassword,
    setShowConfirmPassword,
    error,
    success,
    isPending,
    handleRegister,
    requireApproval,
  } = useRegisterForm();

  return (
    <AuthFormCard>
      <Link href="/login" asChild>
        <Pressable className="mb-3 flex-row items-center gap-1 min-h-11 self-start rounded-full bg-bg-elevated/70 px-2 py-1">
          <Ionicons name="chevron-back" size={14} color="#a1a1aa" />
          <Text className="text-xs font-semibold text-text-secondary">Back to sign in</Text>
        </Pressable>
      </Link>

      <Text className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
        Register
      </Text>
      <Text
        className="mt-1 text-3xl text-text-primary"
        style={{ fontFamily: "Courier New", fontWeight: "900" }}
      >
        Create your account
      </Text>
      <Text className="mt-1 text-sm text-text-secondary">
        {requireApproval ? "New accounts require approval during our limited rollout." : "Your watch history starts here."}
      </Text>

      <View className="mt-5">
        <FieldGroup>
          <Field
            label="Email" value={email} onChangeText={setEmail} editable={!isPending}
            keyboardType="email-address" autoComplete={Platform.OS === "ios" ? "username" : "email"}
            autoCorrect={false} autoCapitalize="none"
            returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordInput.current?.focus()}
          />
          <Field
            divider ref={passwordInput} label="Password" value={password}
            onChangeText={setPassword} editable={!isPending} autoCapitalize="none" autoCorrect={false}
            secureTextEntry={!showPassword} onReveal={() => setShowPassword(prev => !prev)}
            autoComplete="new-password" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => confirmInput.current?.focus()}
          />
          <Field
            divider ref={confirmInput} label="Confirm password" value={confirmPassword}
            onChangeText={setConfirmPassword} editable={!isPending} autoCapitalize="none" autoCorrect={false}
            secureTextEntry={!showConfirmPassword} onReveal={() => setShowConfirmPassword(prev => !prev)}
            autoComplete="new-password" returnKeyType="go" onSubmitEditing={handleRegister}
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
        onPress={handleRegister}
        disabled={isPending}
        className="mt-4 min-h-12 items-center justify-center rounded-full bg-primary py-3 active:opacity-90"
      >
        {isPending ? (
          <BrandLoader compact onPrimary />
        ) : (
          <Text className="text-sm font-black uppercase tracking-wide text-white">{requireApproval ? "Request access" : "Create Account"}</Text>
        )}
      </Pressable>

      <View className="mt-4 flex-row items-center justify-center gap-1">
        <Text className="text-sm text-text-secondary">Already have an account?</Text>
        <Link href="/login" asChild>
          <Pressable className="min-h-11 justify-center">
            <Text className="text-sm font-bold text-primary">Sign in</Text>
          </Pressable>
        </Link>
      </View>
    </AuthFormCard>
  );
}

export default function RegisterRoute() {
  // Web uses the ticket page that matches the landing; native keeps this screen.
  return Platform.OS === "web" ? <AuthTicket mode="signUp" /> : <RegisterScreen />;
}
