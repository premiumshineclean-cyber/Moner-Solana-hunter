# Atlas project file: schema-as-code for the hunter database (PostgreSQL 16).
# Desired state: schema/schema.sql. Versioned migrations: migrations/.
#   atlas migrate diff <name> --env local     # generate a migration from schema.sql
#   atlas migrate lint --env local --latest 1 # lint the newest migration
#   atlas migrate apply --env railway         # apply (Railway pre-deploy, scripts/migrate.sh)
#   scripts/drift-check.sh                    # drift check: live DB vs migrations
# ATLAS_DEV_URL is an empty scratch Postgres database Atlas uses to compute and lint changes.

variable "dev_url" {
  type    = string
  default = getenv("ATLAS_DEV_URL")
}

variable "database_url" {
  type    = string
  default = getenv("DATABASE_URL")
}

lint {
  destructive {
    error = true
  }
  data_depend {
    error = true
  }
  incompatible {
    error = true
  }
}

env "local" {
  src = "file://schema/schema.sql"
  dev = var.dev_url
  url = var.database_url
  migration {
    dir = "file://migrations"
  }
  format {
    migrate {
      diff = "{{ sql . \"  \" }}"
    }
  }
}

env "ci" {
  src = "file://schema/schema.sql"
  dev = var.dev_url
  migration {
    dir = "file://migrations"
  }
}

# Production: only applies migrations/ to DATABASE_URL, so it needs no dev database.
env "railway" {
  url = var.database_url
  migration {
    dir = "file://migrations"
  }
}
