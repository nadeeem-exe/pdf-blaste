import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import {
  GithubAuthProvider,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { firebaseConfig } from "./firebase-config.js";

const authDialog = document.getElementById("auth-dialog");
const authOpenButton = document.getElementById("auth-open");
const providerList = document.getElementById("auth-provider-list");
const providerButtons = [...document.querySelectorAll("[data-provider]")];
const authAccount = document.getElementById("auth-account");
const authStatus = document.getElementById("auth-status");
const authSetup = document.getElementById("auth-setup");
const authEmailForm = document.getElementById("auth-email-form");
const authEmail = document.getElementById("auth-email");
const authPassword = document.getElementById("auth-password");
const authEmailSubmit = document.getElementById("auth-email-submit");
const authModeToggle = document.getElementById("auth-mode-toggle");
const authResetPassword = document.getElementById("auth-reset-password");
const authTitle = document.getElementById("auth-title");
let creatingAccount = false;

function setStatus(message, state = "info") {
  authStatus.textContent = message;
  authStatus.classList.remove("auth-error", "auth-success", "auth-light");
  authStatus.classList.add(state === "error" ? "auth-error" : state === "success" ? "auth-success" : "auth-light");
}

function isConfigured() {
  const requiredKeys = ["apiKey", "authDomain", "projectId", "appId"];
  return requiredKeys.every((key) => {
    const value = firebaseConfig[key];
    return typeof value === "string" && value.trim() !== "" && !value.startsWith("YOUR_");
  });
}

function authErrorMessage(error) {
  switch (error.code) {
    case "auth/account-exists-with-different-credential":
      return "An account with this email already uses another sign-in method.";
    case "auth/email-already-in-use":
      return "An account already exists for this email. Try signing in instead.";
    case "auth/invalid-email":
      return "Enter a valid email address.";
    case "auth/invalid-credential":
    case "auth/user-not-found":
    case "auth/wrong-password":
      return "The email or password is incorrect.";
    case "auth/weak-password":
    case "auth/password-does-not-meet-requirements":
      return "Choose a stronger password that meets Firebase's password policy.";
    case "auth/popup-closed-by-user":
      return "The sign-in window was closed before finishing.";
    case "auth/popup-blocked":
      return "Your browser blocked the sign-in popup. Allow popups and try again.";
    case "auth/unauthorized-domain":
      return "This site is not an authorized Firebase domain. Add it in Firebase Authentication settings.";
    case "auth/operation-not-allowed":
      return "This sign-in provider is not enabled in Firebase Authentication.";
    case "auth/network-request-failed":
      return "Could not reach Firebase. Check your internet connection and try again.";
    case "auth/too-many-requests":
      return "Too many attempts. Wait a little while, then try again.";
    default:
      return "Sign-in failed. Check your Firebase provider settings and try again.";
  }
}

function setFormMode(createAccount) {
  creatingAccount = createAccount;
  authTitle.textContent = creatingAccount ? "Create your account" : "Sign in to PDF BLASTE";
  authEmailSubmit.textContent = creatingAccount ? "Create account" : "Sign in with email";
  authModeToggle.textContent = creatingAccount ? "Already have an account? Sign in" : "Create an account";
  authResetPassword.hidden = creatingAccount;
  authPassword.autocomplete = creatingAccount ? "new-password" : "current-password";
  setStatus(creatingAccount ? "Create an account using your email and a password." : "Choose a sign-in method.");
}

authModeToggle.addEventListener("click", () => setFormMode(!creatingAccount));

if (!isConfigured()) {
  setStatus("Firebase is not configured yet.");
} else {
  let auth;
  try {
    auth = getAuth(initializeApp(firebaseConfig));
  } catch (error) {
    console.error("Firebase Authentication could not be initialized:", error);
    setStatus("Firebase could not be initialized. Check firebase-config.js.", "error");
  }

  if (auth) {
    let activeUser = null;
    authSetup.hidden = true;
    providerButtons.forEach((button) => { button.disabled = false; });
    authEmail.disabled = false;
    authPassword.disabled = false;
    authEmailSubmit.disabled = false;
    authModeToggle.disabled = false;
    authResetPassword.disabled = false;

    onAuthStateChanged(auth, (user) => {
      activeUser = user;
      window.pdfBlasteAuth = user
        ? { signedIn: true, getIdToken: () => activeUser.getIdToken() }
        : null;
      window.dispatchEvent(new CustomEvent("pdf-blaste-auth-state", { detail: { signedIn: Boolean(user) } }));
      const signedIn = Boolean(user);
      providerList.classList.toggle("hidden", signedIn);
      authAccount.classList.toggle("hidden", !signedIn);
      authOpenButton.textContent = signedIn ? "Account" : "Sign in";
      authOpenButton.setAttribute("aria-label", signedIn ? "Open account menu" : "Sign in");

      if (user) {
        authTitle.textContent = "Your account";
        document.getElementById("auth-user-name").textContent = user.displayName || "PDF BLASTE user";
        document.getElementById("auth-user-email").textContent = user.email || "";
        setStatus("You are signed in securely with Firebase.", "success");
      } else {
        authEmailForm.reset();
        setFormMode(false);
        setStatus("Choose a provider to securely connect your account.");
      }
    }, (error) => {
      console.error("Firebase Authentication state could not be read:", error);
      setStatus("Could not check your sign-in state. Reload the page and try again.", "error");
    });

    authEmailForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      authEmailSubmit.disabled = true;
      authModeToggle.disabled = true;
      authResetPassword.disabled = true;
      setStatus(creatingAccount ? "Creating your account…" : "Signing in…");

      try {
        const email = authEmail.value.trim();
        if (creatingAccount) {
          await createUserWithEmailAndPassword(auth, email, authPassword.value);
        } else {
          await signInWithEmailAndPassword(auth, email, authPassword.value);
        }
      } catch (error) {
        console.error("Firebase email/password sign-in failed:", error);
        setStatus(authErrorMessage(error), "error");
      } finally {
        authEmailSubmit.disabled = false;
        authModeToggle.disabled = false;
        authResetPassword.disabled = creatingAccount;
      }
    });

    authResetPassword.addEventListener("click", async () => {
      const email = authEmail.value.trim();
      if (!email) {
        authEmail.focus();
        setStatus("Enter your email first, then request a password reset.", "error");
        return;
      }

      authResetPassword.disabled = true;
      try {
        await sendPasswordResetEmail(auth, email);
        setStatus("If that email has an account, password reset instructions are on the way.", "success");
      } catch (error) {
        console.error("Firebase password reset failed:", error);
        if (error.code === "auth/user-not-found") {
          setStatus("If that email has an account, password reset instructions are on the way.", "success");
        } else {
          setStatus(authErrorMessage(error), "error");
        }
      } finally {
        authResetPassword.disabled = false;
      }
    });

    getRedirectResult(auth).catch((error) => {
      console.error("Firebase sign-in redirect failed:", error);
      setStatus(authErrorMessage(error), "error");
      authDialog.showModal();
    });

    providerButtons.forEach((button) => {
      button.addEventListener("click", async () => {
        const provider = button.dataset.provider === "google"
          ? new GoogleAuthProvider()
          : new GithubAuthProvider();
        providerButtons.forEach((providerButton) => { providerButton.disabled = true; });
        setStatus(`Connecting to ${button.dataset.provider === "google" ? "Google" : "GitHub"}…`);

        try {
          if (window.matchMedia("(pointer: coarse)").matches) {
            await signInWithRedirect(auth, provider);
          } else {
            await signInWithPopup(auth, provider);
          }
        } catch (error) {
          console.error("Firebase provider sign-in failed:", error);
          setStatus(authErrorMessage(error), "error");
        } finally {
          providerButtons.forEach((providerButton) => { providerButton.disabled = false; });
        }
      });
    });

    document.getElementById("auth-signout").addEventListener("click", async () => {
      try {
        await signOut(auth);
        setStatus("You have been signed out.", "success");
      } catch (error) {
        console.error("Firebase sign-out failed:", error);
        setStatus("Could not sign out. Please try again.", "error");
      }
    });
  }
}
