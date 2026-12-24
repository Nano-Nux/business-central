package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"business-central-backend/internal/ai/domain"
	"business-central-backend/internal/ai/ports/outbound"
	"business-central-backend/internal/app"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Repository struct {
	pool *pgxpool.Pool
}

func NewRepository(pool *pgxpool.Pool) outbound.Repository {
	return &Repository{pool: pool}
}

func (r *Repository) CreateConversation(ctx context.Context, merchantID, membershipID string, shopID *string, title string) (domain.Conversation, error) {
	tx, err := r.beginActorTx(ctx, merchantID, false)
	if err != nil {
		return domain.Conversation{}, err
	}
	defer tx.Rollback(ctx)
	if shopID == nil || strings.TrimSpace(*shopID) == "" {
		err = app.NewError("SHOP_REQUIRED", "Select a shop before using AI chat.", 400)
		return domain.Conversation{}, err
	}
	if err = authorizeShop(ctx, tx, merchantID, membershipID, *shopID, outbound.ActorIdentity(ctx)); err != nil {
		return domain.Conversation{}, err
	}

	if strings.TrimSpace(title) == "" {
		title = "New Conversation"
	}
	var c domain.Conversation
	err = tx.QueryRow(ctx, `
		WITH inserted AS (
			INSERT INTO ai_conversations (merchant_id, membership_id, shop_id, title)
			VALUES ($1::uuid, $2::uuid, $3::uuid, $4)
			RETURNING id, merchant_id, membership_id, shop_id, title, created_at, updated_at
		)
		SELECT i.id, i.merchant_id, i.membership_id, i.shop_id, s.name, i.title, i.created_at, i.updated_at
		FROM inserted i
		LEFT JOIN shops s ON s.id = i.shop_id AND s.merchant_id = i.merchant_id
	`, merchantID, membershipID, shopID, title).Scan(&c.ID, &c.MerchantID, &c.MembershipID, &c.ShopID, &c.ShopName, &c.Title, &c.CreatedAt, &c.UpdatedAt)
	if err != nil {
		return c, err
	}
	return c, tx.Commit(ctx)
}

func (r *Repository) GetConversation(ctx context.Context, merchantID, membershipID, id string) (domain.Conversation, error) {
	tx, err := r.beginActorTx(ctx, merchantID, true)
	if err != nil {
		return domain.Conversation{}, err
	}
	defer tx.Rollback(ctx)

	var c domain.Conversation
	err = tx.QueryRow(ctx, `
		SELECT c.id, c.merchant_id, c.membership_id, c.shop_id, s.name, c.title, c.created_at, c.updated_at
		FROM ai_conversations c
		LEFT JOIN shops s ON s.id = c.shop_id AND s.merchant_id = c.merchant_id
		WHERE c.id = $1::uuid AND c.merchant_id = $2::uuid AND c.membership_id = $3::uuid
	`, id, merchantID, membershipID).Scan(&c.ID, &c.MerchantID, &c.MembershipID, &c.ShopID, &c.ShopName, &c.Title, &c.CreatedAt, &c.UpdatedAt)
	return c, err
}

func (r *Repository) ListConversations(ctx context.Context, merchantID, membershipID string, shopID *string, limit int) ([]domain.Conversation, error) {
	tx, err := r.beginActorTx(ctx, merchantID, true)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if shopID == nil || strings.TrimSpace(*shopID) == "" {
		err = app.NewError("SHOP_REQUIRED", "Select a shop before using AI chat.", 400)
		return nil, err
	}
	if err = authorizeShop(ctx, tx, merchantID, membershipID, *shopID, outbound.ActorIdentity(ctx)); err != nil {
		return nil, err
	}

	if limit <= 0 || limit > 100 {
		limit = 50
	}
	query := `
		SELECT c.id, c.merchant_id, c.membership_id, c.shop_id, s.name, c.title, c.created_at, c.updated_at
		FROM ai_conversations c
		LEFT JOIN shops s ON s.id = c.shop_id AND s.merchant_id = c.merchant_id
		WHERE c.merchant_id = $1::uuid AND c.membership_id = $2::uuid
	`
	args := []any{merchantID, membershipID}
	if shopID != nil && *shopID != "" {
		query += fmt.Sprintf(" AND c.shop_id = $%d::uuid", len(args)+1)
		args = append(args, *shopID)
	}
	query += fmt.Sprintf(" ORDER BY c.updated_at DESC LIMIT $%d", len(args)+1)
	args = append(args, limit)

	rows, err := tx.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	conversations := make([]domain.Conversation, 0)
	for rows.Next() {
		var c domain.Conversation
		if err := rows.Scan(&c.ID, &c.MerchantID, &c.MembershipID, &c.ShopID, &c.ShopName, &c.Title, &c.CreatedAt, &c.UpdatedAt); err != nil {
			return nil, err
		}
		conversations = append(conversations, c)
	}
	return conversations, rows.Err()
}

func (r *Repository) UpdateConversationTitle(ctx context.Context, merchantID, membershipID, id, title string) error {
	tx, err := r.beginActorTx(ctx, merchantID, false)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	_, err = tx.Exec(ctx, `
		UPDATE ai_conversations
		SET title = $4, updated_at = now()
		WHERE id = $1::uuid AND merchant_id = $2::uuid AND membership_id = $3::uuid
	`, id, merchantID, membershipID, title)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (r *Repository) DeleteConversation(ctx context.Context, merchantID, membershipID, id string) error {
	tx, err := r.beginActorTx(ctx, merchantID, false)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	cmdTag, err := tx.Exec(ctx, `
		DELETE FROM ai_conversations
		WHERE id = $1::uuid AND merchant_id = $2::uuid AND membership_id = $3::uuid
	`, id, merchantID, membershipID)
	if err != nil {
		return err
	}
	if cmdTag.RowsAffected() == 0 {
		return errors.New("conversation not found or not owned by user")
	}
	return tx.Commit(ctx)
}

func (r *Repository) SaveMessage(ctx context.Context, msg domain.Message) (domain.Message, error) {
	tx, err := r.beginActorTx(ctx, msg.MerchantID, false)
	if err != nil {
		return domain.Message{}, err
	}
	defer tx.Rollback(ctx)

	var saved domain.Message
	err = tx.QueryRow(ctx, `
		INSERT INTO ai_messages (conversation_id, merchant_id, membership_id, sender_type, content, raw_query_data)
		SELECT c.id,$2::uuid,$3::uuid,$4,$5,$6 FROM ai_conversations c WHERE c.id=$1::uuid AND c.merchant_id=$2::uuid AND c.membership_id=$3::uuid
		RETURNING id, conversation_id, merchant_id, membership_id, sender_type, content, raw_query_data, created_at
	`, msg.ConversationID, msg.MerchantID, msg.MembershipID, msg.SenderType, msg.Content, msg.RawQueryData).
		Scan(&saved.ID, &saved.ConversationID, &saved.MerchantID, &saved.MembershipID, &saved.SenderType, &saved.Content, &saved.RawQueryData, &saved.CreatedAt)
	if err != nil {
		return domain.Message{}, err
	}

	// Touch the conversation updated_at
	_, _ = tx.Exec(ctx, `UPDATE ai_conversations SET updated_at = now() WHERE id = $1::uuid AND merchant_id=$2::uuid AND membership_id=$3::uuid`, msg.ConversationID, msg.MerchantID, msg.MembershipID)

	return saved, tx.Commit(ctx)
}

func (r *Repository) ListMessages(ctx context.Context, merchantID, membershipID, conversationID string) ([]domain.Message, error) {
	tx, err := r.beginActorTx(ctx, merchantID, true)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	rows, err := tx.Query(ctx, `
		SELECT id, conversation_id, merchant_id, membership_id, sender_type, content, raw_query_data, created_at
		FROM ai_messages
		WHERE conversation_id = $1::uuid AND merchant_id = $2::uuid AND membership_id = $3::uuid
		ORDER BY created_at ASC
	`, conversationID, merchantID, membershipID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	messages := make([]domain.Message, 0)
	for rows.Next() {
		var m domain.Message
		if err := rows.Scan(&m.ID, &m.ConversationID, &m.MerchantID, &m.MembershipID, &m.SenderType, &m.Content, &m.RawQueryData, &m.CreatedAt); err != nil {
			return nil, err
		}
		messages = append(messages, m)
	}
	return messages, rows.Err()
}

// AuthorizeShop checks current database membership rather than trusting a client
// shop ID or a stale token. The same check runs again inside every data read.
func authorizeShop(ctx context.Context, tx pgx.Tx, merchantID, membershipID, shopID, identityID string) error {
	var allowed bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (
 SELECT 1 FROM shops s JOIN merchants m ON m.id=s.merchant_id JOIN user_memberships um ON um.merchant_id=s.merchant_id
 WHERE s.merchant_id=$1::uuid AND s.id=$2::uuid AND s.is_active AND m.is_active
 AND um.id=$3::uuid AND um.identity_id=$4::uuid AND um.is_active AND (um.shop_id IS NULL OR um.shop_id=s.id))`, merchantID, shopID, membershipID, identityID).Scan(&allowed)
	if err != nil {
		return fmt.Errorf("authorize shop: %w", err)
	}
	if !allowed {
		return errors.New("shop not accessible")
	}
	return nil
}
func (r *Repository) AuthorizeShop(ctx context.Context, merchantID, membershipID, shopID string) error {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.merchant_id',$1,true),set_config('app.user_id',$2,true)", merchantID, outbound.ActorIdentity(ctx)); err != nil {
		return err
	}
	return authorizeShop(ctx, tx, merchantID, membershipID, shopID, outbound.ActorIdentity(ctx))
}
func (r *Repository) ExecuteReadOnlyQuery(ctx context.Context, merchantID, membershipID, shopID, userID string, query domain.ReadQuery, isStaff bool) ([]map[string]any, error) {
	sql, args, err := CompileReadQuery(query, merchantID, shopID, isStaff)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", domain.ErrInvalidRead, err)
	}
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	_, err = tx.Exec(ctx, "SELECT set_config('app.merchant_id',$1,true), set_config('app.user_id',$2,true), set_config('statement_timeout','5000',true), set_config('lock_timeout','1000',true)", merchantID, userID)
	if err != nil {
		return nil, err
	}
	if err = authorizeShop(ctx, tx, merchantID, membershipID, shopID, userID); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, sql, args...)
	if err != nil {
		return nil, fmt.Errorf("execute scoped read: %w", err)
	}
	defer rows.Close()
	fields := rows.FieldDescriptions()
	results := make([]map[string]any, 0)
	payloadBytes := 0
	for rows.Next() {
		values, err := rows.Values()
		if err != nil {
			return nil, err
		}
		row := make(map[string]any, len(fields))
		for i, field := range fields {
			val := values[i]
			if b, ok := val.([]byte); ok {
				val = string(b)
			}
			row[field.Name] = val
		}
		encoded, err := json.Marshal(row)
		if err != nil {
			return nil, err
		}
		payloadBytes += len(encoded)
		if payloadBytes > 128*1024 {
			return nil, errors.New("read result exceeds safe payload size")
		}
		results = append(results, row)
	}
	return results, rows.Err()
}

func (r *Repository) IsAIAssistantEnabled(ctx context.Context, merchantID string) (bool, error) {
	tx, err := r.beginActorTx(ctx, merchantID, true)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)

	var enabled bool
	err = tx.QueryRow(ctx, `SELECT COALESCE(ai_assistant_enabled, false) FROM merchants WHERE id = $1::uuid`, merchantID).Scan(&enabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return enabled, err
}

func (r *Repository) GetAIUsage(ctx context.Context, merchantID string) (int, int, error) {
	tx, err := r.beginActorTx(ctx, merchantID, true)
	if err != nil {
		return 0, 0, err
	}
	defer tx.Rollback(ctx)

	var usageCount, usageLimit int
	err = tx.QueryRow(ctx, `
		SELECT COALESCE(ai_usage_count, 0), COALESCE(ai_usage_limit, 50)
		FROM merchants
		WHERE id = $1::uuid
	`, merchantID).Scan(&usageCount, &usageLimit)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, 50, nil
	}
	return usageCount, usageLimit, err
}

func (r *Repository) IncrementAIUsage(ctx context.Context, merchantID string) (int, error) {
	tx, err := r.beginActorTx(ctx, merchantID, false)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)

	var newCount int
	err = tx.QueryRow(ctx, `
		UPDATE merchants
		SET ai_usage_count = COALESCE(ai_usage_count, 0) + 1, updated_at = now()
		WHERE id = $1::uuid AND COALESCE(ai_usage_count,0)<COALESCE(ai_usage_limit,50)
		RETURNING ai_usage_count
	`, merchantID).Scan(&newCount)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, app.NewError("AI_USAGE_LIMIT_EXCEEDED", "Nanonux AI Assistant usage limit reached.", 403)
	}
	if err != nil {
		return 0, err
	}
	return newCount, tx.Commit(ctx)
}

func (r *Repository) GetMerchantContext(ctx context.Context, merchantID string) (currency string, merchantName string, err error) {
	tx, err := r.beginActorTx(ctx, merchantID, true)
	if err != nil {
		return "", "", err
	}
	defer tx.Rollback(ctx)

	err = tx.QueryRow(ctx, `SELECT COALESCE(default_currency_code, 'USD'), COALESCE(name, 'Store') FROM merchants WHERE id = $1::uuid`, merchantID).Scan(&currency, &merchantName)
	return currency, merchantName, err
}

func (r *Repository) GetShopContext(ctx context.Context, merchantID, shopID string) (shopName string, shopCode string, err error) {
	tx, err := r.beginActorTx(ctx, merchantID, true)
	if err != nil {
		return "", "", err
	}
	defer tx.Rollback(ctx)

	err = tx.QueryRow(ctx, `SELECT COALESCE(name, 'Shop'), COALESCE(code, '') FROM shops WHERE id = $1::uuid AND merchant_id = $2::uuid`, shopID, merchantID).Scan(&shopName, &shopCode)
	return shopName, shopCode, err
}

func (r *Repository) GetAdminAIStats(ctx context.Context) (domain.AIAdminStats, error) {
	var stats domain.AIAdminStats
	tx, err := r.beginActorTx(ctx, "", true)
	if err != nil {
		return stats, err
	}
	defer tx.Rollback(ctx)

	// Count messages
	err = tx.QueryRow(ctx, `SELECT count(*) FROM ai_messages`).Scan(&stats.TotalMessages)
	if err != nil {
		return stats, fmt.Errorf("count ai_messages: %w", err)
	}

	// Count conversations
	err = tx.QueryRow(ctx, `SELECT count(*) FROM ai_conversations`).Scan(&stats.TotalConversations)
	if err != nil {
		return stats, fmt.Errorf("count ai_conversations: %w", err)
	}

	// Count merchants with AI assistant enabled
	err = tx.QueryRow(ctx, `SELECT count(*) FROM merchants WHERE COALESCE(ai_assistant_enabled, false) = true`).Scan(&stats.TotalMerchantsWithAI)
	if err != nil {
		return stats, fmt.Errorf("count merchants with ai: %w", err)
	}

	// Last deletion log
	var lastLog domain.AIDeletionLog
	var delByIdentityID *string
	row := tx.QueryRow(ctx, `
		SELECT id, deleted_by_identity_id::text, deleted_by_email, deleted_by_name, deleted_at, messages_count, conversations_count, created_at
		FROM ai_chat_deletion_logs
		ORDER BY deleted_at DESC
		LIMIT 1
	`)
	if err := row.Scan(&lastLog.ID, &delByIdentityID, &lastLog.DeletedByEmail, &lastLog.DeletedByName, &lastLog.DeletedAt, &lastLog.MessagesCount, &lastLog.ConversationsCount, &lastLog.CreatedAt); err == nil {
		lastLog.DeletedByIdentityID = delByIdentityID
		stats.LastDeletion = &lastLog
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return stats, fmt.Errorf("fetch last deletion log: %w", err)
	}

	return stats, nil
}

func (r *Repository) PurgeAllAIChats(ctx context.Context, adminIdentityID string) (domain.PurgeAIResult, error) {
	tx, err := r.beginActorTx(ctx, "", false)
	if err != nil {
		return domain.PurgeAIResult{}, fmt.Errorf("begin purge transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	// Fetch admin details
	var adminEmail, adminName string
	err = tx.QueryRow(ctx, `SELECT email FROM user_identities WHERE id = $1::uuid`, adminIdentityID).Scan(&adminEmail)
	if err != nil {
		adminEmail = "platform-admin"
		adminName = "Platform Administrator"
	} else {
		adminName = adminEmail
	}

	// Count messages and conversations to purge
	var msgCount, convCount int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM ai_messages`).Scan(&msgCount); err != nil {
		return domain.PurgeAIResult{}, fmt.Errorf("count messages before purge: %w", err)
	}
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM ai_conversations`).Scan(&convCount); err != nil {
		return domain.PurgeAIResult{}, fmt.Errorf("count conversations before purge: %w", err)
	}

	// Purge messages and conversations
	if _, err := tx.Exec(ctx, `DELETE FROM ai_messages`); err != nil {
		return domain.PurgeAIResult{}, fmt.Errorf("delete ai_messages: %w", err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM ai_conversations`); err != nil {
		return domain.PurgeAIResult{}, fmt.Errorf("delete ai_conversations: %w", err)
	}

	// Record in audit log in UTC
	nowUTC := time.Now().UTC()
	var logID string
	err = tx.QueryRow(ctx, `
		INSERT INTO ai_chat_deletion_logs (
			deleted_by_identity_id, deleted_by_email, deleted_by_name, deleted_at, messages_count, conversations_count, created_at
		) VALUES ($1::uuid, $2, $3, $4, $5, $6, $4)
		RETURNING id
	`, adminIdentityID, adminEmail, adminName, nowUTC, msgCount, convCount).Scan(&logID)
	if err != nil {
		return domain.PurgeAIResult{}, fmt.Errorf("insert deletion log: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return domain.PurgeAIResult{}, fmt.Errorf("commit purge transaction: %w", err)
	}

	deletionLog := domain.AIDeletionLog{
		ID:                  logID,
		DeletedByIdentityID: &adminIdentityID,
		DeletedByEmail:      adminEmail,
		DeletedByName:       adminName,
		DeletedAt:           nowUTC,
		MessagesCount:       msgCount,
		ConversationsCount:  convCount,
		CreatedAt:           nowUTC,
	}

	return domain.PurgeAIResult{
		DeletedMessages:      msgCount,
		DeletedConversations: convCount,
		Log:                  deletionLog,
	}, nil
}

func (r *Repository) ListAIDeletionLogs(ctx context.Context, limit int) ([]domain.AIDeletionLog, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}

	tx, err := r.beginActorTx(ctx, "", true)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	rows, err := tx.Query(ctx, `
		SELECT id, deleted_by_identity_id::text, deleted_by_email, deleted_by_name, deleted_at, messages_count, conversations_count, created_at
		FROM ai_chat_deletion_logs
		ORDER BY deleted_at DESC
		LIMIT $1
	`, limit)
	if err != nil {
		return nil, fmt.Errorf("list deletion logs: %w", err)
	}
	defer rows.Close()

	logs := make([]domain.AIDeletionLog, 0)
	for rows.Next() {
		var l domain.AIDeletionLog
		var delByIdentityID *string
		if err := rows.Scan(&l.ID, &delByIdentityID, &l.DeletedByEmail, &l.DeletedByName, &l.DeletedAt, &l.MessagesCount, &l.ConversationsCount, &l.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan deletion log: %w", err)
		}
		l.DeletedByIdentityID = delByIdentityID
		logs = append(logs, l)
	}

	return logs, rows.Err()
}

func (r *Repository) beginActorTx(ctx context.Context, merchantID string, readOnly bool) (pgx.Tx, error) {
	options := pgx.TxOptions{}
	if readOnly {
		options.AccessMode = pgx.ReadOnly
	}
	tx, err := r.pool.BeginTx(ctx, options)
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx, "SELECT set_config('app.merchant_id',$1,true),set_config('app.user_id',$2,true)", merchantID, outbound.ActorIdentity(ctx))
	if err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	return tx, nil
}
