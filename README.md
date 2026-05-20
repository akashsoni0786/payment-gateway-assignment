# Payment Gateway — Razorpay Integration

A production-grade payment processing system built with **Node.js + Express + MongoDB + Razorpay**.

## Architecture

```
src/
├── app.js                    # Express entry point
├── config/
│   ├── database.js           # MongoDB connection
│   ├── redis.js              # Redis/IORedis client
│   └── swagger.yaml          # OpenAPI 3.0 spec
├── controllers/
│   ├── paymentController.js  # HTTP handlers
│   ├── webhookController.js  # Razorpay webhook handler
│   └── healthController.js   # Health check
├── middlewares/
│   ├── validation.js         # Joi request validation
│   ├── rateLimiter.js        # express-rate-limit
│   └── errorHandler.js       # Centralized error handling
├── models/
│   ├── Payment.js            # Payment schema + state machine
│   └── IdempotencyKey.js     # Idempotency store (24h TTL)
├── queues/
│   └── retryQueue.js         # Bull queue for async retries
├── routes/
│   ├── paymentRoutes.js
│   └── webhookRoutes.js
├── services/
│   ├── gatewayService.js     # Razorpay API + simulation
│   ├── paymentService.js     # Core payment logic
│   └── webhookService.js     # Webhook processing
├── utils/
│   ├── circuitBreaker.js     # Circuit breaker pattern
│   ├── retry.js              # Exponential backoff
│   └── logger.js             # Winston structured logging
└── tests/
    ├── setup.js              # MongoDB in-memory setup
    ├── paymentService.test.js
    ├── circuitBreaker.test.js
    ├── retry.test.js
    └── api.test.js
```

## Prerequisites

- Node.js 18+
- MongoDB 6+ (local or Atlas)
- Redis 7+ (for Bull queue — optional, falls back gracefully)

## Setup

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env with your Razorpay keys and MongoDB URI

# 3. Start MongoDB (if local)
mongod --dbpath /data/db

# 4. Start Redis (optional, for queue)
redis-server

# 5. Run server
npm run dev        # development with hot reload
npm start          # production
```

## Environment Variables

| Variable | Description | Default |
|---|---|---|
| `MONGODB_URI` | MongoDB connection string | `mongodb://localhost:27017/payment_gateway` |
| `RAZORPAY_KEY_ID` | Razorpay Key ID (from Dashboard) | — |
| `RAZORPAY_KEY_SECRET` | Razorpay Key Secret | — |
| `RAZORPAY_WEBHOOK_SECRET` | Webhook signature secret | — |
| `REDIS_HOST` | Redis host | `localhost` |
| `MAX_RETRY_ATTEMPTS` | Max payment retries | `3` |
| `CIRCUIT_BREAKER_THRESHOLD` | Failures before tripping | `5` |
| `RATE_LIMIT_MAX_REQUESTS` | Requests per 15 min window | `100` |

## Payment Flow

```
Client                    Server                   Razorpay
  │                          │                         │
  │  POST /api/payments       │                         │
  │  Idempotency-Key: <uuid>  │                         │
  │ ─────────────────────── ► │                         │
  │                          │── createOrder ─────────► │
  │                          │◄── orderId ─────────────│
  │◄── {paymentId, orderId}── │                         │
  │                          │                         │
  │── open Razorpay checkout ────────────────────────► │
  │◄── payment result {paymentId, signature} ──────────│
  │                          │                         │
  │  POST /api/payments/:id/process                     │
  │ ─────────────────────── ► │                         │
  │                          │── capturePayment ──────► │
  │                          │◄── captured ────────────│
  │◄── {status: success} ─── │                         │
  │                          │◄── webhook (async) ──── │
```

## API Reference

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/payments` | Initiate payment |
| GET | `/api/payments` | List payments |
| GET | `/api/payments/:id` | Get payment status |
| POST | `/api/payments/:id/process` | Confirm payment after checkout |
| POST | `/api/payments/:id/retry` | Schedule retry |
| POST | `/api/webhooks/razorpay` | Razorpay webhook receiver |
| GET | `/health` | System health |
| GET | `/api/docs` | Swagger UI |

### Initiate Payment

```bash
curl -X POST http://localhost:3000/api/payments \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{
    "amount": 10000,
    "currency": "INR",
    "customerId": "cust_123",
    "customerEmail": "user@example.com",
    "description": "Order #1234"
  }'
```

### Confirm Payment

```bash
curl -X POST http://localhost:3000/api/payments/<paymentId>/process \
  -H "Content-Type: application/json" \
  -d '{
    "razorpayPaymentId": "pay_AbCdEf",
    "razorpaySignature": "<signature from Razorpay checkout>"
  }'
```

## Razorpay Dashboard Setup

1. Go to **Settings > Webhooks**
2. Add URL: `https://your-domain.com/api/webhooks/razorpay`
3. Select events: `payment.captured`, `payment.failed`, `order.paid`
4. Copy the webhook secret to `RAZORPAY_WEBHOOK_SECRET`

## Key Design Decisions

### Idempotency
Every payment initiation requires an `Idempotency-Key` header. Duplicate requests within 24 hours return the cached response without creating a new payment.

### Concurrency Control
Uses MongoDB's `findOneAndUpdate` with a version field (optimistic locking) to prevent race conditions when two requests try to process the same payment simultaneously.

### Retry Strategy
Failed payments are enqueued in Bull (Redis) with exponential backoff:
- Attempt 1: ~1s delay
- Attempt 2: ~2s delay  
- Attempt 3: ~4s delay

Falls back to in-process setTimeout if Redis is unavailable.

### Circuit Breaker
After 5 consecutive gateway failures, the circuit opens for 60 seconds. During this time, all payment requests fail fast with a `503` response rather than waiting for timeouts.

### Webhook Deduplication
Duplicate webhook events are detected by a composite event ID and silently ignored. Conflicting states (e.g., webhook says `captured` but payment shows `failed`) are resolved in favour of the gateway.

## Running Tests

```bash
npm test                # all tests
npm run test:coverage   # with coverage report
```

Test coverage includes:
- Payment lifecycle (pending → processing → success/failed)
- Idempotency (duplicate key detection)
- Retry logic (max attempts, non-retryable errors)
- Circuit breaker state machine
- Concurrency (duplicate process requests)
- Webhook handling (valid, invalid signature, duplicates, conflicts)
- API validation (missing headers, invalid body)
