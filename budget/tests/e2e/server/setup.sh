#!/bin/bash
# Runs once inside the test server container: installs Nextcloud on the test
# database and points every outside host name at fakes.php.txt over https.
set -e
occ() { runuser -u www-data -- php /var/www/html/occ "$@"; }

openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout /etc/ssl/fakes.key -out /etc/ssl/fakes.crt \
	-subj "/CN=fakes" -addext "subjectAltName=$(echo "$FAKE_HOSTS" | sed 's/\([^ ]*\)/DNS:\1/g;s/ /,/g')" 2>/dev/null
cat > /etc/apache2/sites-available/fakes.conf <<CONF
<VirtualHost *:443>
	ServerName fakes
	DocumentRoot /srv/fakes
	SSLEngine on
	SSLCertificateFile /etc/ssl/fakes.crt
	SSLCertificateKeyFile /etc/ssl/fakes.key
	SetEnvIf Authorization "(.*)" HTTP_AUTHORIZATION=\$1
	<Directory /srv/fakes>
		Require all granted
		FallbackResource /index.php
	</Directory>
</VirtualHost>
CONF
cat > /etc/apache2/sites-available/control.conf <<CONF
Listen 81
<VirtualHost *:81>
	DocumentRoot /srv/control
	<Directory /srv/control>
		Require all granted
	</Directory>
</VirtualHost>
CONF
touch /tmp/fakes.log && chown www-data: /tmp/fakes.log
a2enmod -q ssl >/dev/null && a2ensite -q fakes control >/dev/null

occ maintenance:install --no-interaction --database pgsql --database-host db --database-name nextcloud \
	--database-user nextcloud --database-pass nextcloud --admin-user admin --admin-pass admin-e2e
occ config:system:set trusted_domains 1 --value="$PUBLIC_HOST"
occ config:system:set overwrite.cli.url --value="http://$PUBLIC_HOST"
occ config:system:set overwritehost --value="$PUBLIC_HOST"
# The tests sign in and call the app far faster than a person does
occ config:system:set auth.bruteforce.protection.enabled --type=boolean --value=false
occ config:system:set ratelimit.protection.enabled --type=boolean --value=false
# The stand-ins live on this same machine
occ config:system:set allow_local_remote_servers --type=boolean --value=true
occ config:system:set mail_smtpmode --value=smtp
occ config:system:set mail_smtphost --value=mail
occ config:system:set mail_smtpport --value=1025
occ config:system:set mail_from_address --value=budget
occ config:system:set mail_domain --value=example.org
occ config:system:set skeletondirectory --value=
occ config:system:set debug --type=boolean --value=false
occ config:app:set password_policy enabled --value=no >/dev/null 2>&1 || true
occ app:disable password_policy firstrunwizard recommendations app_api >/dev/null 2>&1 || true
occ background:cron
occ security:certificates:import /etc/ssl/fakes.crt
