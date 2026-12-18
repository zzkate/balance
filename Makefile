###############################
# Common defaults/definitions #
###############################

# Checks two given strings for equality.
eq = $(if $(or $(1),$(2)),$(and $(findstring $(1),$(2)),\
                                $(findstring $(2),$(1))),1)




###########
# Aliases #
###########

down: docker.down


up: docker.up




###################
# Docker commands #
###################

# Stop Docker Compose environment and remove all related containers.
#
# Usage:
#	make docker.down

docker.down:
	-docker compose down --rmi=local -v


# Run Docker Compose environment.
#
# Keeps the database volume: only `make down` removes data.
#
# Usage:
#	make docker.up [( [background=no]
#	                | background=yes [log=(no|yes)] )]

# Attached, the default: the logs of the whole stack in the foreground, and
# Ctrl+C stops it. `background=yes` detaches instead. There is deliberately
# no `--abort-on-container-exit`: the `migrate` service exits on purpose
# once the migrations are applied, and that flag would stop the whole stack
# with it.
docker.up:
	docker compose up --build $(if $(call eq,$(background),yes),-d,)
ifeq ($(background),yes)
ifeq ($(log),yes)
	docker compose logs -f
endif
endif




##################
# .PHONY section #
##################

.PHONY: down up \
        docker.down docker.up
