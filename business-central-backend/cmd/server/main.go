package main

import (
	"context"
	"encoding/base64"
	"log"
	"time"

	httpadapter "business-central-backend/internal/adapters/inbound/http"
	aigemini "business-central-backend/internal/ai/adapters/outbound/gemini"
	aipostgres "business-central-backend/internal/ai/adapters/outbound/postgres"
	aiapp "business-central-backend/internal/ai/application"
	authpostgres "business-central-backend/internal/auth/adapters/outbound/postgres"
	authapp "business-central-backend/internal/auth/application"
	backuppostgres "business-central-backend/internal/backup/adapters/outbound/postgres"
	backupstorage "business-central-backend/internal/backup/adapters/outbound/storage"
	backupapp "business-central-backend/internal/backup/application"
	catalogpostgres "business-central-backend/internal/catalog/adapters/outbound/postgres"
	catalogseaweedfs "business-central-backend/internal/catalog/adapters/outbound/seaweedfs"
	catalogapp "business-central-backend/internal/catalog/application"
	"business-central-backend/internal/config"
	"business-central-backend/internal/database"
	"business-central-backend/internal/media"
	operationspostgres "business-central-backend/internal/operations/adapters/outbound/postgres"
	operationsapp "business-central-backend/internal/operations/application"
	"business-central-backend/internal/portalbundle"
	pospostgres "business-central-backend/internal/pos/adapters/outbound/postgres"
	posapp "business-central-backend/internal/pos/application"
	receptionisthttp "business-central-backend/internal/receptionist/adapters/inbound/http"
	receptionistgemini "business-central-backend/internal/receptionist/adapters/outbound/gemini"
	receptionistgoogle "business-central-backend/internal/receptionist/adapters/outbound/google"
	receptionistpostgres "business-central-backend/internal/receptionist/adapters/outbound/postgres"
	receptionistapp "business-central-backend/internal/receptionist/application"
	reportspostgres "business-central-backend/internal/reports/adapters/outbound/postgres"
	reportsapp "business-central-backend/internal/reports/application"
	servicespostgres "business-central-backend/internal/services/adapters/outbound/postgres"
	servicesapp "business-central-backend/internal/services/application"
	synchronizationpostgres "business-central-backend/internal/synchronization/adapters/outbound/postgres"
	synchronizationapp "business-central-backend/internal/synchronization/application"
	telegramhttp "business-central-backend/internal/telegram/adapters/outbound/botapi"
	telegrampostgres "business-central-backend/internal/telegram/adapters/outbound/postgres"
	telegramapp "business-central-backend/internal/telegram/application"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	pool, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatal(err)
	}
	defer pool.Close()
	if cfg.AutoInitSchema {
		exists, schemaErr := database.HasCoreSchema(ctx, pool)
		if schemaErr != nil {
			log.Fatal(schemaErr)
		}
		if !exists {
			if err := database.ApplySchema(ctx, pool, "schema.sql"); err != nil {
				log.Fatal(err)
			}
		}
	}
	if cfg.AutoMigrate {
		if err := database.Migrate(ctx, pool); err != nil {
			log.Fatal(err)
		}
	}

	if ignores, roleErr := database.IgnoresTenantRules(ctx, pool); roleErr != nil {
		log.Fatal(roleErr)
	} else if ignores {
		log.Print("WARNING: the database user is a superuser or has BYPASSRLS, so PostgreSQL does not separate merchants. See deploy/harden-database-role.sql.")
	}

	authService := authpostgres.NewRepository(pool, cfg.JWTSecret, cfg.AccessTokenTTL, cfg.RefreshTokenTTL, cfg.PasswordCost)
	if cfg.AdminEmail != "" {
		created, err := authService.BootstrapDefaultAdmin(ctx, cfg.AdminEmail, cfg.AdminPassword)
		if err != nil {
			log.Fatal(err)
		}
		if created {
			log.Printf("default platform admin created for %s", cfg.AdminEmail)
		} else {
			log.Printf("default platform admin bootstrap skipped; an existing user was found")
		}
	} else if cfg.PlatformAdminEmail != "" {
		if err := authService.BootstrapPlatformAdmin(ctx, cfg.PlatformAdminEmail, cfg.PlatformAdminPassword); err != nil {
			log.Fatal(err)
		}
		log.Printf("platform admin bootstrap ready for %s", cfg.PlatformAdminEmail)
	}
	imageStorage := catalogseaweedfs.New(cfg.SeaweedFSFilerURL, cfg.SeaweedFSFilerAuthorization)
	backupsStorage, err := backupstorage.NewFileSystemStorage(cfg.BackupsDir)
	if err != nil {
		log.Fatal(err)
	}
	backupService := backupapp.NewService(backuppostgres.NewRepository(pool), backupsStorage)

	aiLLMClient := aigemini.NewClient(aigemini.Config{
		APIKey:                       cfg.GeminiAPIKey,
		QueryGenerateAIModel:         cfg.QueryGenerateAIModel,
		QueryGenerateAIModelFallback: cfg.QueryGenerateAIModelFallback,
		HumanizerAIModel:             cfg.HumanizerAIModel,
		HumanizerAIModelFallback:     cfg.HumanizerAIModelFallback,
	})
	aiService := aiapp.NewService(aipostgres.NewRepository(pool), aiLLMClient, authapp.NewService(authService))
	telegramService := telegramapp.NewService(telegrampostgres.NewRepository(pool), telegramhttp.New(cfg.TelegramBotToken), cfg.TelegramWebhookSecret, cfg.TelegramBotName, cfg.PublicBaseURL)
	go telegramService.RunOutbox(context.Background())
	receptionistKey, keyErr := base64.StdEncoding.DecodeString(cfg.ReceptionistEncryptionKey)
	if cfg.ReceptionistEncryptionKey != "" && (keyErr != nil || len(receptionistKey) != 32) {
		log.Fatal("RECEPTIONIST_ENCRYPTION_KEY must be a base64-encoded 32-byte key")
	}
	googleCalendar := &receptionistgoogle.Client{ClientID: cfg.ReceptionistGoogleClientID, ClientSecret: cfg.ReceptionistGoogleClientSecret, RedirectURL: cfg.ReceptionistGoogleRedirectURL}
	receptionist := &receptionistapp.Service{Repo: &receptionistpostgres.Repository{Pool: pool}, LLM: &receptionistgemini.Client{APIKey: cfg.ReceptionistGeminiAPIKey, Model: cfg.ReceptionistModel}, Calendar: googleCalendar, OAuth: googleCalendar, EncryptionKey: receptionistKey}

	api := httpadapter.New(pool, httpadapter.Dependencies{
		AI:              aiService,
		Receptionist:    &receptionisthttp.Handler{Service: receptionist, AdminURL: cfg.ReceptionistAdminURL, CallbackURL: cfg.ReceptionistGoogleRedirectURL},
		Authentication:  authapp.NewService(authService),
		Backup:          backupService,
		BundlesDir:      cfg.PortalBundlesDir,
		PortalUpdates:   portalbundle.NewFiler(cfg.SeaweedFSFilerURL, cfg.SeaweedFSFilerAuthorization),
		Catalog:         catalogapp.NewService(catalogpostgres.NewRepository(pool), imageStorage),
		Media:           media.NewService(imageStorage),
		POS:             posapp.NewService(pospostgres.NewRepository(pool)),
		Operations:      operationsapp.NewService(operationspostgres.NewRepository(pool)),
		Reports:         reportsapp.NewService(reportspostgres.NewRepository(pool)),
		Services:        servicesapp.NewService(servicespostgres.NewRepository(pool)),
		Synchronization: synchronizationapp.NewService(synchronizationpostgres.NewRepository(pool)),
		Telegram:        telegramService,
		CORSOrigin:      cfg.CORSOrigin,
		AuthRateLimit:   cfg.AuthRateLimitPerMinute,
	})
	baseURL := cfg.PublicBaseURL
	log.Printf("backend URL: %s", baseURL)
	log.Printf("swagger URL: %s/swagger/", baseURL)
	log.Printf("API health check: %s/health", baseURL)
	log.Printf("database health check: %s/health/db", baseURL)
	log.Printf("business-central-backend listening on %s:%s", cfg.Host, cfg.Port)
	if err := api.App().Listen(cfg.Host + ":" + cfg.Port); err != nil {
		log.Fatal(err)
	}
}
