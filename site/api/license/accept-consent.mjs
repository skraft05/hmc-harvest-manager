import { bindRoute } from '../../server.mjs'

const route = bindRoute('/api/license/accept-consent')

export default route
export { route as POST }
