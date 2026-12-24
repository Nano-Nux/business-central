package config

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	DatabaseURL                    string
	Host                           string
	Port                           string
	PublicBaseURL                  string
	CORSOrigin                     string
	AuthRateLimitPerMinute         int
	PortalBundlesDir               string
	BackupsDir                     string
	SeaweedFSFilerURL              string
	SeaweedFSFilerAuthorization    string
	JWTSecret                      []byte
	AccessTokenTTL                 time.Duration
	RefreshTokenTTL                time.Duration
	Environment                    string
	AutoMigrate                    bool
	AutoInitSchema                 bool
	PasswordCost                   int
	AdminEmail                     string
	AdminPassword                  string
	PlatformAdminEmail             string
	PlatformAdminPassword          string
	GeminiAPIKey                   string
	QueryGenerateAIModel           string
	QueryGenerateAIModelFallback   string
	HumanizerAIModel               string
	HumanizerAIModelFallback       string
	TelegramBotToken               string
	TelegramBotName                string
	TelegramWebhookSecret          string
	ReceptionistGeminiAPIKey       string
	ReceptionistModel              string
	ReceptionistEncryptionKey      string
	ReceptionistGoogleClientID     string
	ReceptionistGoogleClientSecret string
	ReceptionistGoogleRedirectURL  string
	ReceptionistAdminURL           string
}

func Load() (Config, error) {
	loadDotEnvFile(".env")

	databaseURL := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if databaseURL == "" {
		return Config{}, errors.New("DATABASE_URL is required")
	}
	secret := strings.TrimSpace(os.Getenv("JWT_SECRET"))
	if len(secret) < 32 {
		return Config{}, errors.New("JWT_SECRET must be at least 32 characters")
	}
	platformAdminEmail := strings.ToLower(strings.TrimSpace(os.Getenv("PLATFORM_ADMIN_EMAIL")))
	platformAdminPassword := os.Getenv("PLATFORM_ADMIN_PASSWORD")
	if platformAdminEmail == "" && platformAdminPassword == "" {
		platformAdminEmail = strings.ToLower(strings.TrimSpace(os.Getenv("ADMIN_EMAIL")))
		platformAdminPassword = os.Getenv("ADMIN_PASSWORD")
	}
	if (platformAdminEmail == "") != (platformAdminPassword == "") {
		return Config{}, errors.New("PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD must be provided together")
	}
	adminEmail := strings.ToLower(strings.TrimSpace(os.Getenv("ADMIN_EMAIL")))
	adminPassword := os.Getenv("ADMIN_PASSWORD")
	if (adminEmail == "") != (adminPassword == "") {
		return Config{}, errors.New("ADMIN_EMAIL and ADMIN_PASSWORD must be provided together")
	}

	accessTTL, err := durationEnv("ACCESS_TOKEN_TTL", 24*time.Hour)
	if err != nil {
		return Config{}, err
	}
	refreshTTL, err := durationEnv("REFRESH_TOKEN_TTL", 14*24*time.Hour)
	if err != nil {
		return Config{}, err
	}
	cost := intEnv("BCRYPT_COST", 12)
	if cost < 10 || cost > 15 {
		return Config{}, errors.New("BCRYPT_COST must be between 10 and 15")
	}
	telegramToken := strings.TrimSpace(os.Getenv("TELEGRAM_BOT_TOKEN"))
	telegramWebhookSecret := strings.TrimSpace(os.Getenv("TELEGRAM_WEBHOOK_SECRET"))
	if telegramToken != "" && len(telegramWebhookSecret) < 32 {
		return Config{}, errors.New("TELEGRAM_WEBHOOK_SECRET must be at least 32 characters when TELEGRAM_BOT_TOKEN is configured")
	}

	port := envOr("PORT", "8080")
	environment := envOr("APP_ENV", "development")
	publicBaseURL := envOr("PUBLIC_BASE_URL", fmt.Sprintf("http://localhost:%s", port))
	corsOrigin := strings.TrimSpace(os.Getenv("CORS_ORIGIN"))
	if corsOrigin == "" {
		if strings.EqualFold(environment, "production") {
			return Config{}, errors.New("CORS_ORIGIN must be set explicitly in production (comma-separated portal/admin origins)")
		}
		corsOrigin = "*"
	}
	authRateLimit, err := strconv.Atoi(envOr("AUTH_RATE_LIMIT_PER_MINUTE", "10"))
	if err != nil || authRateLimit < 0 {
		return Config{}, errors.New("AUTH_RATE_LIMIT_PER_MINUTE must be a non-negative integer")
	}
	return Config{
		DatabaseURL:                    databaseURL,
		Host:                           envOr("HOST", "0.0.0.0"),
		Port:                           port,
		PublicBaseURL:                  strings.TrimRight(publicBaseURL, "/"),
		CORSOrigin:                     corsOrigin,
		AuthRateLimitPerMinute:         authRateLimit,
		PortalBundlesDir:               envOr("PORTAL_BUNDLES_DIR", "./data/bundles"),
		BackupsDir:                     envOr("BACKUPS_DIR", "./data/backups"),
		SeaweedFSFilerURL:              envOr("SEAWEEDFS_FILER_URL", "http://localhost:8888"),
		SeaweedFSFilerAuthorization:    strings.TrimSpace(os.Getenv("SEAWEEDFS_FILER_AUTHORIZATION")),
		JWTSecret:                      []byte(secret),
		AccessTokenTTL:                 accessTTL,
		RefreshTokenTTL:                refreshTTL,
		Environment:                    environment,
		AutoMigrate:                    boolEnv("AUTO_MIGRATE", true),
		AutoInitSchema:                 boolEnv("AUTO_INIT_SCHEMA", false),
		PasswordCost:                   cost,
		AdminEmail:                     adminEmail,
		AdminPassword:                  adminPassword,
		PlatformAdminEmail:             platformAdminEmail,
		PlatformAdminPassword:          platformAdminPassword,
		GeminiAPIKey:                   strings.TrimSpace(os.Getenv("GEMINI_API_KEY")),
		QueryGenerateAIModel:           envOr("QUERY_GENERATE_AI_MODEL", "gemini-3.5-flash-lite"),
		QueryGenerateAIModelFallback:   envOr("QUERY_GENERATE_AI_MODEL_FALL_BACK", "gemini-3.1-flash-lite"),
		HumanizerAIModel:               envOr("HUMANIZER_AI_MODEL", "gemma-4-31b"),
		HumanizerAIModelFallback:       envOr("HUMANIZER_AI_MODEL_FALL_BACK", "gemma-4-27b"),
		TelegramBotToken:               telegramToken,
		TelegramBotName:                strings.TrimPrefix(strings.TrimSpace(os.Getenv("TELEGRAM_BOT_NAME")), "@"),
		TelegramWebhookSecret:          telegramWebhookSecret,
		ReceptionistGeminiAPIKey:       envOr("RECEPTIONIST_GEMINI_API_KEY", strings.TrimSpace(os.Getenv("GEMINI_API_KEY"))),
		ReceptionistModel:              envOr("RECEPTIONIST_AI_MODEL", "gemini-2.5-flash"),
		ReceptionistEncryptionKey:      strings.TrimSpace(os.Getenv("RECEPTIONIST_ENCRYPTION_KEY")),
		ReceptionistGoogleClientID:     strings.TrimSpace(os.Getenv("RECEPTIONIST_GOOGLE_CLIENT_ID")),
		ReceptionistGoogleClientSecret: strings.TrimSpace(os.Getenv("RECEPTIONIST_GOOGLE_CLIENT_SECRET")),
		ReceptionistGoogleRedirectURL:  strings.TrimSpace(os.Getenv("RECEPTIONIST_GOOGLE_REDIRECT_URL")),
		ReceptionistAdminURL:           envOr("RECEPTIONIST_ADMIN_URL", "http://localhost:3000/receptionist"),
	}, nil
}

func loadDotEnvFile(path string) {
	contents, err := os.ReadFile(path)
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(contents), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		parts := strings.SplitN(line, "=", 2)
		if len(parts) != 2 {
			continue
		}
		key := strings.TrimSpace(parts[0])
		value := strings.Trim(strings.TrimSpace(parts[1]), "\"'")
		if key != "" {
			if _, exists := os.LookupEnv(key); !exists {
				_ = os.Setenv(key, value)
			}
		}
	}
}

func durationEnv(key string, fallback time.Duration) (time.Duration, error) {
	value := os.Getenv(key)
	if value == "" {
		return fallback, nil
	}
	duration, err := time.ParseDuration(value)
	if err != nil || duration <= 0 {
		return 0, fmt.Errorf("%s must be a positive duration: %w", key, err)
	}
	return duration, nil
}

func intEnv(key string, fallback int) int {
	value, err := strconv.Atoi(os.Getenv(key))
	if err != nil {
		return fallback
	}
	return value
}

func boolEnv(key string, fallback bool) bool {
	value, err := strconv.ParseBool(os.Getenv(key))
	if err != nil {
		return fallback
	}
	return value
}

func envOr(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}
